import { App, Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import { AVAILABLE_LOCALES, nativeName, t as tr } from "./i18n";
import { DEFAULT_KEYCHAIN_NAMES, toSecretId } from "./keychainNames";
import type TaskNotesGoogleTasksPlugin from "./main";
import { errorMessage } from "./util";
import { DEFAULT_SETTINGS, TaskNotesFallback } from "./settings";
import { getTaskNotesSettings, resolveConfig } from "./tasknotes/config";
import { TaskNoteRepository } from "./tasknotes/repository";
import { SyncLogModal } from "./syncLogModal";
import { MAX_LISTS_PER_SYNC } from "./sync/lists";
import { SYNC_LOG_LIMIT } from "./sync/model";

export class SettingsTab extends PluginSettingTab {
	constructor(app: App, private plugin: TaskNotesGoogleTasksPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		// Many buttons rebuild the whole screen. Emptying it scrolls to the top, so put it back.
		const scroller = this.scrollParent();
		const scrollTop = scroller.scrollTop;
		containerEl.empty();
		containerEl.addClass("tngt-settings"); // makes the texts selectable, see styles.css
		this.accountSection(containerEl);
		this.syncSection(containerEl);
		this.listsSection(containerEl);
		this.behaviourSection(containerEl);
		this.taskNotesSection(containerEl);
		this.advancedSection(containerEl);
		this.languageSection(containerEl);
		scroller.scrollTop = scrollTop;
	}

	/**
	 * The settings as Markdown, for a person who configures with a chat or an agent. It reads the screen,
	 * so the names, hints and current values always match what the user sees, with nothing to keep in step.
	 * Secrets never appear: the two OAuth fields are skipped, and the sign-in status shows no token.
	 */
	toMarkdown(): string {
		this.display();
		const out = ["# TaskNotes Google Tasks Sync: settings", "", "Each line is: setting name, current value, then its hint. To act on lists from a script, see docs/AUTOMATION.md in the plugin repository.", ""];
		for (const item of Array.from(this.containerEl.querySelectorAll<HTMLElement>(".setting-item"))) {
			const name = item.querySelector(".setting-item-name")?.textContent?.trim() ?? "";
			const desc = item.querySelector(".setting-item-description")?.textContent?.trim() ?? "";
			if (item.hasClass("setting-item-heading")) { out.push("", `## ${name}`, ""); continue; }
			const values: string[] = [];
			if (!item.hasClass("tngt-secret")) { // the two OAuth fields, found by a class so the check works in every language
				for (const c of Array.from(item.querySelectorAll<HTMLElement>(".setting-item-control input, .setting-item-control select"))) {
					if (c instanceof HTMLSelectElement) values.push(c.selectedOptions[0]?.text ?? "");
					else if (c instanceof HTMLInputElement && c.type === "checkbox") values.push(c.checked ? "on" : "off");
					else if (c instanceof HTMLInputElement && c.type === "text") values.push(c.value || "(empty)");
				}
			}
			const shown = values.filter((v, k) => v !== values[k - 1]); // a dropdown can appear twice in the DOM
			out.push(`- **${name}**${shown.length ? `: ${shown.join(" / ")}` : ""}${desc ? ` — ${desc}` : ""}`);
		}
		return out.join("\n").replace(/\n{3,}/g, "\n\n") + "\n";
	}

	/** The element that scrolls the settings. It is an ancestor of containerEl, not containerEl itself. */
	private scrollParent(): HTMLElement {
		for (let e: HTMLElement | null = this.containerEl; e; e = e.parentElement) {
			const y = getComputedStyle(e).overflowY;
			if ((y === "auto" || y === "scroll") && e.scrollHeight > e.clientHeight) return e;
		}
		return this.containerEl;
	}

	private get s() {
		return this.plugin.settings;
	}

	private get secrets() {
		return this.plugin.secrets;
	}

	private save = async () => {
		await this.plugin.saveSettings();
	};

	private saveSecrets = async () => {
		await this.plugin.saveSecrets();
	};

	/** The language of this plugin. By default it follows TaskNotes, as its other settings do. */
	private languageSection(el: HTMLElement) {
		new Setting(el)
			.setName(tr("language.name"))
			.setDesc(tr("language.desc"))
			.addDropdown((d) => {
				d.addOption("tasknotes", tr("language.tasknotes"));
				d.addOption("system", tr("language.system"));
				for (const l of AVAILABLE_LOCALES) d.addOption(l, nativeName(l));
				d.setValue(this.s.uiLanguage).onChange(async (v) => {
					this.s.uiLanguage = v;
					await this.save();
					this.plugin.applyLocale();
					this.plugin.refreshStatusBar();
					this.display();
				});
			});
	}

	private accountSection(el: HTMLElement) {
		new Setting(el).setName(tr("account.heading")).setHeading();
		el.createEl("p", {
			cls: "setting-item-description",
			text: tr("account.intro"),
		});
		new Setting(el)
			.setName(tr("account.storage.name"))
			.setDesc(tr("account.storage.desc"))
			.addDropdown((d) => {
				d.addOption("file", tr("account.storage.file"));
				// The Keychain API needs Obsidian 1.11.4. Without it, offer no Keychain (but keep showing it if the vault already uses it).
				if (this.app.secretStorage || this.s.secretsBackend === "os") d.addOption("os", this.app.secretStorage ? tr("account.storage.keychain") : tr("account.storage.keychainOld"));
				d.setValue(this.s.secretsBackend).onChange(async (v) => {
					if (v === "os" && !this.app.secretStorage) {
						new Notice(tr("account.storage.needsNewer"));
						return this.display();
					}
					await this.plugin.setSecretsBackend(v as "file" | "os");
					this.display();
				});
			});
		if (this.s.secretsBackend === "os") this.keychainFields(el);
		else {
			new Setting(el).setName(tr("account.clientId")).setClass("tngt-secret").addText((tx) =>
				tx.setPlaceholder("…apps.googleusercontent.com").setValue(this.secrets.clientId).onChange(async (v) => {
					this.secrets.clientId = v.trim();
					await this.saveSecrets();
				}));
			new Setting(el).setName(tr("account.clientSecret")).setClass("tngt-secret").addText((tx) => {
				tx.inputEl.type = "password";
				tx.setValue(this.secrets.clientSecret).onChange(async (v) => {
					this.secrets.clientSecret = v.trim();
					await this.saveSecrets();
				});
			});
		}
		const signedIn = !!this.secrets.tokens;
		const ended = signedIn && this.plugin.signInEnded;
		const pending = this.plugin.signInPending;
		new Setting(el)
			.setName(pending ? tr("account.status.waiting") : ended ? tr("account.status.ended") : signedIn ? tr("account.status.signedIn") : tr("account.status.signedOut"))
			.setDesc(pending
				? tr("account.status.waitingDesc")
				: ended
				? tr("account.status.endedDesc")
				: signedIn ? tr("account.status.signedInDesc") : tr("account.status.signedOutDesc"))
			.addButton((b) =>
				pending
					? b.setButtonText(tr("account.button.cancelSignIn")).onClick(() => this.plugin.cancelSignIn())
					: signedIn && !ended
					? b.setButtonText(tr("account.button.signOut")).onClick(async () => {
						await this.plugin.signOut();
						this.display();
					})
					: b.setButtonText(tr("account.button.signIn")).setCta().onClick(async () => {
						const done = this.plugin.signIn();
						this.display(); // now shows the Cancel button
						await done;
						this.display();
					}));
	}

	/** Keychain mode: pick the client ID and secret entries, as in BRAT, and name the entry that holds the tokens. */
	private keychainFields(el: HTMLElement) {
		const n = this.s.keychainNames;
		// The Link… dialog has no way to suggest a name, so the hint shows one to copy.
		const hint = (what: string, suggestion: string, chosen: string) => createFragment((f) => {
			f.appendText(tr("keychain.hint.pick", { what }) + " ");
			f.appendText(chosen ? tr("keychain.hint.selected") + " " : tr("keychain.hint.none") + " ");
			if (chosen) f.createEl("code", { text: chosen });
			if (chosen && !this.app.secretStorage?.getSecret(chosen)) f.appendText(" " + tr("keychain.hint.empty"));
			f.appendText(chosen ? ". " + tr("keychain.hint.suggested") + " " : tr("keychain.hint.suggested") + " ");
			const code = f.createEl("code", { text: suggestion, cls: "tngt-copy", attr: { title: tr("keychain.hint.clickToCopy") } });
			code.addEventListener("click", () => {
				void navigator.clipboard.writeText(suggestion).then(() => new Notice(tr("keychain.hint.copied", { name: suggestion })));
			});
		});
		const picker = (name: string, desc: DocumentFragment, key: "clientId" | "clientSecret") =>
			new Setting(el).setName(name).setDesc(desc).setClass("tngt-secret").addComponent((c) =>
				new SecretComponent(this.app, c).setValue(n[key]).onChange(async (id) => {
					await this.plugin.setKeychainName(key, id ?? "");
					this.display();
				}));
		picker(tr("account.clientId"), hint(tr("keychain.what.clientId"), DEFAULT_KEYCHAIN_NAMES.clientId, n.clientId), "clientId");
		picker(tr("account.clientSecret"), hint(tr("keychain.what.clientSecret"), DEFAULT_KEYCHAIN_NAMES.clientSecret, n.clientSecret), "clientSecret");
		const inFile = this.s.tokensLocation === "file";
		new Setting(el)
			.setName(tr("keychain.tokens.name"))
			.setDesc(inFile
				? tr("keychain.tokens.inFile")
				: tr("keychain.tokens.inKeychain"))
			.addDropdown((d) => d
				.addOption("keychain", tr("keychain.tokens.optionKeychain"))
				.addOption("file", tr("keychain.tokens.optionFile"))
				.setValue(this.s.tokensLocation)
				.onChange(async (v) => {
					try { await this.plugin.setTokensLocation(v as "keychain" | "file"); }
					catch (e) { new Notice(tr("keychain.tokens.moveFailed", { error: errorMessage(e) }), 10_000); }
					this.display();
				}));
		if (inFile) return;
		new Setting(el)
			.setName(tr("keychain.entry.name"))
			.setDesc(tr("keychain.entry.desc"))
			.addText((t) => {
				t.setValue(n.tokens);
				t.inputEl.addEventListener("change", async () => {
					const id = toSecretId(t.getValue());
					if (!id) {
						new Notice(tr("keychain.entry.needsName"));
						t.setValue(this.s.keychainNames.tokens);
						return;
					}
					await this.plugin.setKeychainName("tokens", id);
					this.display();
				});
			});
	}

	private syncSection(el: HTMLElement) {
		new Setting(el).setName(tr("sync.heading")).setHeading();
		const here = this.plugin.hostname;
		const chosen = this.s.syncHost.trim();
		const status = !chosen
			? tr("sync.host.every")
			: chosen === here ? tr("sync.host.thisComputer") : tr("sync.host.other", { host: chosen });
		new Setting(el)
			.setName(tr("sync.host.name"))
			.setDesc(tr("sync.host.desc", { status, device: here ?? tr("sync.host.mobile") }))
			.addText((t) =>
				t.setPlaceholder(tr("sync.host.placeholder")).setValue(this.s.syncHost).onChange(async (v) => {
					await this.plugin.setSyncHost(v.trim(), true);
				}))
			.addButton((b) => {
				b.setButtonText(tr("sync.host.useThis")).setDisabled(!here || chosen === here).onClick(async () => {
					if (!here) return;
					await this.plugin.setSyncHost(here);
					this.display();
				});
			});
		new Setting(el).setName(tr("sync.auto")).addToggle((t) =>
			t.setValue(this.s.autoSync).onChange(async (v) => {
				this.s.autoSync = v;
				await this.save();
				this.plugin.restartInterval();
			}));
		new Setting(el)
			.setName(tr("sync.interval.name"))
			.setDesc(tr("sync.interval.desc", { value: DEFAULT_SETTINGS.syncIntervalMinutes }))
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "1";
				t.setValue(String(this.s.syncIntervalMinutes)).onChange(async (v) => {
					const n = Number(v);
					if (!Number.isFinite(n) || n < 1) return;
					this.s.syncIntervalMinutes = n;
					await this.save();
					this.plugin.restartInterval();
				});
			});
		new Setting(el)
			.setName(tr("sync.pause.name"))
			.setDesc(tr("sync.pause.desc"))
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "0";
				t.setValue(String(this.s.requestPauseMs)).onChange(async (v) => {
					const n = Math.floor(Number(v));
					if (!Number.isFinite(n) || n < 0) return;
					this.s.requestPauseMs = n;
					await this.save();
				});
			});
		new Setting(el)
			.setName(tr("sync.fetch.name"))
			.setDesc(tr("sync.fetch.desc"))
			.addDropdown((d) => d
				.addOption("all", tr("sync.fetch.all"))
				.addOption("changed", tr("sync.fetch.changed"))
				.setValue(this.s.fetchMode)
				.onChange(async (v) => {
					this.s.fetchMode = v as "all" | "changed";
					await this.save();
					this.display();
				}));
		if (this.s.fetchMode === "changed") {
			new Setting(el)
				.setName(tr("sync.fullCheck.name"))
				.setDesc(tr("sync.fullCheck.desc"))
				.addText((t) => {
					t.inputEl.type = "number";
					t.inputEl.min = "0";
					t.setValue(String(this.s.fullCheckHours)).onChange(async (v) => {
						const n = Number(v);
						if (!Number.isFinite(n) || n < 0) return;
						this.s.fullCheckHours = n;
						await this.save();
					});
				});
		}
		new Setting(el)
			.setName(tr("sync.listsPerSync.name"))
			.setDesc(tr("sync.listsPerSync.desc"))
			.addText((t) => {
				t.inputEl.type = "number";
				t.inputEl.min = "0";
				t.setValue(String(this.s.listsPerSync)).onChange(async (v) => {
					const n = Math.floor(Number(v));
					if (!Number.isFinite(n) || n < 0) return;
					this.s.listsPerSync = n;
					await this.save();
				});
			});
		new Setting(el)
			.setName(tr("sync.onChange.name"))
			.setDesc(tr("sync.onChange.desc"))
			.addToggle((t) =>
				t.setValue(this.s.syncOnChange).onChange(async (v) => {
					this.s.syncOnChange = v;
					await this.save();
				}));
		new Setting(el).setName(tr("sync.onStartup")).addToggle((t) =>
			t.setValue(this.s.syncOnStartup).onChange(async (v) => {
				this.s.syncOnStartup = v;
				await this.save();
			}));
		new Setting(el)
			.setName(tr("sync.statusBar.name"))
			.setDesc(tr("sync.statusBar.desc", { command: tr("command.toggleStatusBar") }))
			.addToggle((t) =>
				t.setValue(this.s.showStatusBar).onChange(async (v) => {
					await this.plugin.setStatusBarVisible(v);
				}));
		new Setting(el)
			.setName(tr("sync.statusStyle.name"))
			.setDesc(tr("sync.statusStyle.desc"))
			.addDropdown((d) => d
				.addOption("text", tr("sync.statusStyle.text"))
				.addOption("compact", tr("sync.statusStyle.compact"))
				.addOption("icon", tr("sync.statusStyle.icon"))
				.setValue(this.s.statusBarStyle)
				.onChange(async (v) => {
					this.s.statusBarStyle = v as "text" | "compact" | "icon";
					await this.plugin.saveSettings();
					this.plugin.refreshStatusBar();
				}));
		new Setting(el)
			.setName(tr("sync.now.name"))
			.setDesc(this.plugin.lastSync ? tr("sync.now.last", { time: new Date(this.plugin.lastSync).toLocaleString() }) : tr("sync.now.never"))
			.addButton((b) => b.setButtonText(tr("sync.now.button")).onClick(async () => {
				await this.plugin.sync(true);
				this.display();
			}));
	}

	private listsSection(el: HTMLElement) {
		new Setting(el).setName(tr("lists.heading")).setHeading();
		el.createEl("p", {
			cls: "setting-item-description",
			text: tr("lists.intro"),
		});
		new Setting(el).setName(tr("lists.refresh.name")).addButton((b) =>
			b.setButtonText(tr("lists.refresh.button")).setDisabled(!this.secrets.tokens).onClick(async () => {
				await this.plugin.refreshLists();
				this.display();
			}));

		el.createEl("h4", { cls: "tngt-subheading", text: tr("lists.sub.yours") });
		if (this.s.listMappings.length === 0) {
			el.createEl("p", { cls: "tngt-empty", text: tr("lists.empty") });
		}

		const counts = new Map<string, number>();
		for (const m of this.s.listMappings) {
			const c = m.context.trim().replace(/^@/, "");
			if (m.enabled && c) counts.set(c, (counts.get(c) ?? 0) + 1);
		}

		for (const m of this.s.listMappings) {
			const ctx = m.context.trim().replace(/^@/, "");
			const problems: string[] = [];
			if (!m.present) problems.push(tr("lists.problem.gone"));
			if (m.enabled && !ctx) problems.push(tr("lists.problem.needsContext"));
			if (m.enabled && ctx && (counts.get(ctx) ?? 0) > 1) problems.push(tr("lists.problem.duplicate", { context: ctx }));
			const setting = new Setting(el)
				.setName(m.listTitle)
				.setDesc(problems.join(" ") || (m.enabled ? tr("lists.syncsWith", { context: ctx }) : tr("lists.notSynced")))
				.addText((t) => {
					t.setPlaceholder(tr("lists.contextPlaceholder")).setValue(m.context).onChange(async (v) => {
						m.context = v.trim().replace(/^@/, "");
						await this.save();
					});
					this.suggestContexts(t.inputEl);
				})
				.addToggle((t) =>
					t.setTooltip(tr("lists.syncThis")).setValue(m.enabled).onChange(async (v) => {
						m.enabled = v;
						await this.save();
						this.display();
					}));
			if (problems.length) setting.descEl.addClass("tngt-warning");
			if (!m.present) {
				setting.addExtraButton((b) => b.setIcon("trash").setTooltip(tr("lists.forget")).onClick(async () => {
					this.s.listMappings = this.s.listMappings.filter((x) => x !== m);
					await this.save();
					this.display();
				}));
			}
		}

		// Everything that creates a list sits together: the contexts that need one, then a manual list, then the automatic switch.
		el.createEl("h4", { cls: "tngt-subheading", text: tr("lists.sub.create") });
		this.unmappedContexts(el);
		this.createListRow(el);
		this.autoCreateRow(el);
	}

	private newList = { title: "", context: "" };
	/** The Google list name typed for each context without a list. Blank means the context name. */
	private titles = new Map<string, string>();

	/** Create a list in Google and map it to a context, then redraw. */
	private async createList(context: string, title: string): Promise<boolean> {
		const r = await this.plugin.createList(context, title);
		this.display();
		return r.ok;
	}

	/** Create a list by hand: the Google list name on the left, the TaskNotes context on the right. */
	private createListRow(el: HTMLElement) {
		// An empty context means "the same as the list name", and the field shows that name as its placeholder.
		let contextInput: HTMLInputElement | undefined;
		const sameAsName = () => this.newList.title.trim() || tr("lists.contextPlaceholder");
		new Setting(el)
			.setName(tr("lists.create.name"))
			.setDesc(tr("lists.create.desc"))
			.addText((t) => t.setPlaceholder(tr("lists.create.titlePlaceholder")).setValue(this.newList.title).onChange((v) => {
				this.newList.title = v;
				contextInput?.setAttr("placeholder", sameAsName());
			}))
			.addText((t) => {
				contextInput = t.inputEl;
				t.setPlaceholder(sameAsName()).setValue(this.newList.context).onChange((v) => { this.newList.context = v; });
				this.suggestContexts(t.inputEl);
			})
			.addButton((b) => b.setButtonText(tr("lists.create.button")).setDisabled(!this.secrets.tokens).onClick(async () => {
				const context = this.newList.context.trim() || this.newList.title.trim();
				if (await this.createList(context, this.newList.title)) this.newList = { title: "", context: "" };
			}));
	}

	/** The switch that lets a sync do what the rows above do by hand. */
	private autoCreateRow(el: HTMLElement) {
		new Setting(el)
			.setName(tr("lists.auto.name"))
			.setDesc(tr("lists.auto.desc", { max: MAX_LISTS_PER_SYNC }))
			.addToggle((t) => t.setValue(this.s.createListsAutomatically).onChange(async (v) => {
				this.s.createListsAutomatically = v;
				await this.save();
			}));
	}

	/** Every context on a task note in the vault, sorted. */
	private usedContexts(): string[] {
		const cfg = resolveConfig(this.app, this.s);
		const repo = new TaskNoteRepository(this.app, cfg, this.s.idProperty, this.s.listIdProperty, this.s.linksProperty);
		return [...repo.usedContexts()].sort();
	}

	/** Let a text field pick from the contexts in the vault. It still accepts any typed value, so a new context works. */
	private suggestContexts(input: HTMLInputElement) {
		const id = `tngt-contexts-${Math.random().toString(36).slice(2)}`;
		const list = input.parentElement?.createEl("datalist", { attr: { id } });
		for (const c of this.usedContexts()) list?.createEl("option", { attr: { value: c } });
		input.setAttr("list", id);
	}

	/** Contexts used in the vault that no list maps to. Each row can create its list, with its own Google list name. */
	private unmappedContexts(el: HTMLElement) {
		const mapped = new Set(this.s.listMappings.filter((m) => m.enabled).map((m) => m.context.trim()));
		const used = new Set(this.usedContexts().filter((c) => !mapped.has(c)));
		if (used.size === 0) return;
		new Setting(el)
			.setName(tr("lists.unmapped.name"))
			.setDesc(tr("lists.unmapped.desc"));
		for (const ctx of [...used].sort()) {
			new Setting(el).setName(ctx).setClass("tngt-indent")
				.addText((t) => t.setPlaceholder(ctx).setValue(this.titles.get(ctx) ?? "").onChange((v) => { this.titles.set(ctx, v); }))
				.addButton((b) => b.setButtonText(tr("lists.unmapped.button")).setDisabled(!this.secrets.tokens).onClick(async () => {
					await this.createList(ctx, this.titles.get(ctx) ?? "");
				}));
		}
	}

	private behaviourSection(el: HTMLElement) {
		new Setting(el).setName(tr("behaviour.heading")).setHeading();
		new Setting(el)
			.setName(tr("behaviour.date.name"))
			.setDesc(tr("behaviour.date.desc"))
			.addDropdown((d) => d
				.addOption("due-or-scheduled", tr("behaviour.date.dueOrScheduled"))
				.addOption("due", tr("behaviour.date.due"))
				.addOption("scheduled", tr("behaviour.date.scheduled"))
				.setValue(this.s.dateMapping)
				.onChange(async (v) => {
					this.s.dateMapping = v as typeof this.s.dateMapping;
					await this.save();
				}));
		new Setting(el)
			.setName(tr("behaviour.body.name"))
			.setDesc(tr("behaviour.body.desc"))
			.addToggle((t) => t.setValue(this.s.syncBody).onChange(async (v) => {
				this.s.syncBody = v;
				await this.save();
			}));
		new Setting(el)
			.setName(tr("behaviour.headings.name"))
			.setDesc(tr("behaviour.headings.desc"))
			.addText((t) => t.setValue(this.s.excludeHeadings).onChange(async (v) => {
				this.s.excludeHeadings = v;
				await this.save();
			}));
		new Setting(el)
			.setName(tr("behaviour.section.name"))
			.setDesc(tr("behaviour.section.desc", { headings: tr("behaviour.headings.name") }))
			.addText((t) => t.setValue(this.s.sectionHeading).onChange(async (v) => {
				this.s.sectionHeading = v;
				await this.save();
			}));
		new Setting(el)
			.setName(tr("behaviour.conflict.name"))
			.setDesc(tr("behaviour.conflict.desc"))
			.addDropdown((d) => d
				.addOption("newest", tr("behaviour.conflict.newest"))
				.addOption("obsidian", tr("behaviour.conflict.obsidian"))
				.addOption("google", tr("behaviour.conflict.google"))
				.setValue(this.s.conflictPolicy)
				.onChange(async (v) => {
					this.s.conflictPolicy = v as typeof this.s.conflictPolicy;
					await this.save();
				}));
		new Setting(el)
			.setName(tr("behaviour.order.name"))
			.setDesc(tr("behaviour.order.desc"))
			.addToggle((t) => t.setValue(this.s.orderByPriority).onChange(async (v) => {
				this.s.orderByPriority = v;
				await this.save();
			}));
		new Setting(el)
			.setName(tr("behaviour.propagate.name"))
			.setDesc(tr("behaviour.propagate.desc"))
			.addToggle((t) => t.setValue(this.s.propagateDeletions).onChange(async (v) => {
				this.s.propagateDeletions = v;
				await this.save();
				this.display();
			}));
		if (this.s.propagateDeletions) new Setting(el)
			.setName(tr("behaviour.remoteDelete.name"))
			.setDesc(tr("behaviour.remoteDelete.desc"))
			.addDropdown((d) => d
				.addOption("delete", tr("behaviour.remoteDelete.delete"))
				.addOption("complete", tr("behaviour.remoteDelete.complete"))
				.setValue(this.s.remoteDeleteAction)
				.onChange(async (v) => {
					this.s.remoteDeleteAction = v as typeof this.s.remoteDeleteAction;
					await this.save();
				}));
		new Setting(el)
			.setName(tr("behaviour.includeCompleted.name"))
			.setDesc(tr("behaviour.includeCompleted.desc"))
			.addToggle((t) => t.setValue(this.s.includeCompletedOnLink).onChange(async (v) => {
				this.s.includeCompletedOnLink = v;
				await this.save();
			}));
		this.subtasksSection(el);
	}

	/** Each option marked "(Google's default)" is what Google itself does, and is the default here too. */
	private subtasksSection(el: HTMLElement) {
		new Setting(el).setName(tr("subtasks.heading")).setHeading();
		new Setting(el)
			.setName(tr("subtasks.links.name"))
			.setDesc(tr("subtasks.links.desc"))
			.addDropdown((d) => d
				.addOption("off", tr("subtasks.links.off"))
				.addOption("fromGoogle", tr("subtasks.links.fromGoogle"))
				.addOption("both", tr("subtasks.links.both"))
				.setValue(this.s.subtaskLinkMode)
				.onChange(async (v) => {
					this.s.subtaskLinkMode = v as typeof this.s.subtaskLinkMode;
					await this.save();
				}));
		new Setting(el)
			.setName(tr("subtasks.complete.name"))
			.setDesc(tr("subtasks.complete.desc"))
			.addDropdown((d) => d
				.addOption("google", tr("subtasks.complete.google"))
				.addOption("unnest", tr("subtasks.complete.unnest"))
				.addOption("hold", tr("subtasks.complete.hold"))
				.addOption("ask", tr("subtasks.askMe"))
				.setValue(this.s.parentCompleteAction)
				.onChange(async (v) => {
					this.s.parentCompleteAction = v as typeof this.s.parentCompleteAction;
					await this.save();
				}));
		new Setting(el)
			.setName(tr("subtasks.delete.name"))
			.setDesc(tr("subtasks.delete.desc", { propagate: tr("behaviour.propagate.name") }))
			.addDropdown((d) => d
				.addOption("google", tr("subtasks.delete.google"))
				.addOption("unnest", tr("subtasks.delete.unnest"))
				.addOption("ask", tr("subtasks.askMe"))
				.setValue(this.s.parentDeleteAction)
				.onChange(async (v) => {
					this.s.parentDeleteAction = v as typeof this.s.parentDeleteAction;
					await this.save();
				}));
		new Setting(el)
			.setName(tr("subtasks.move.name"))
			.setDesc(tr("subtasks.move.desc"))
			.addDropdown((d) => d
				.addOption("google", tr("subtasks.move.google"))
				.addOption("unnest", tr("subtasks.move.unnest"))
				.setValue(this.s.parentMoveAction)
				.onChange(async (v) => {
					this.s.parentMoveAction = v as typeof this.s.parentMoveAction;
					await this.save();
				}));
		new Setting(el)
			.setName(tr("subtasks.pending.name"))
			.setDesc(tr("subtasks.pending.desc", { ask: tr("subtasks.askMe"), command: tr("command.pendingDecisions") }))
			.addButton((b) => b.setButtonText(tr("subtasks.pending.button")).onClick(() => this.plugin.openSubtaskDecisions()));
	}

	private taskNotesSection(el: HTMLElement) {
		new Setting(el).setName(tr("taskNotes.heading")).setHeading();
		const detected = !!getTaskNotesSettings(this.app);
		new Setting(el)
			.setName(tr("taskNotes.use.name"))
			.setDesc(detected
				? tr("taskNotes.use.detected")
				: tr("taskNotes.use.missing"))
			.addToggle((t) => t.setValue(this.s.useTaskNotesSettings).onChange(async (v) => {
				this.s.useTaskNotesSettings = v;
				await this.save();
				this.display();
			}));

		const cfg = resolveConfig(this.app, this.s);
		if (cfg.source === "tasknotes") {
			const idText = cfg.identification.kind === "tag" ? tr("taskNotes.inUse.tag", { tag: cfg.identification.tag }) : tr("taskNotes.inUse.property", { name: cfg.identification.name, value: cfg.identification.value });
			el.createEl("p", {
				cls: "setting-item-description",
				text: tr("taskNotes.inUse", { folder: cfg.tasksFolder, ident: idText, open: cfg.defaultOpenStatus, completed: cfg.completedStatuses.map((s) => `“${s}”`).join(", ") }),
			});
			return;
		}

		const field = (key: keyof TaskNotesFallback, name: string, desc?: string) => {
			const st = new Setting(el).setName(name);
			if (desc) st.setDesc(desc);
			const value = this.s.fallback[key];
			if (typeof value === "boolean") {
				st.addToggle((t) => t.setValue(value).onChange(async (v) => {
					(this.s.fallback[key] as boolean) = v;
					await this.save();
				}));
			} else {
				st.addText((t) => t.setValue(value).onChange(async (v) => {
					(this.s.fallback[key] as string) = v.trim();
					await this.save();
				}));
			}
		};
		field("tasksFolder", tr("taskNotes.field.tasksFolder"), tr("taskNotes.field.tasksFolder.desc"));
		field("taskTag", tr("taskNotes.field.taskTag"));
		field("storeTitleInFilename", tr("taskNotes.field.storeTitleInFilename"));
		field("filenameTemplate", tr("taskNotes.field.filenameTemplate"), tr("taskNotes.field.filenameTemplate.desc"));
		field("titleField", tr("taskNotes.field.titleField"));
		field("statusField", tr("taskNotes.field.statusField"));
		field("dueField", tr("taskNotes.field.dueField"));
		field("scheduledField", tr("taskNotes.field.scheduledField"));
		field("contextsField", tr("taskNotes.field.contextsField"));
		field("projectsField", tr("taskNotes.field.projectsField"), tr("taskNotes.field.projectsField.desc"));
		field("priorityField", tr("taskNotes.field.priorityField"));
		field("completedDateField", tr("taskNotes.field.completedDateField"));
		field("dateCreatedField", tr("taskNotes.field.dateCreatedField"));
		field("dateModifiedField", tr("taskNotes.field.dateModifiedField"));
		field("defaultStatus", tr("taskNotes.field.defaultStatus"));
		field("doneStatus", tr("taskNotes.field.doneStatus"));
		field("completedStatuses", tr("taskNotes.field.completedStatuses"), tr("taskNotes.field.completedStatuses.desc"));
		field("defaultPriority", tr("taskNotes.field.defaultPriority"));
	}

	private advancedSection(el: HTMLElement) {
		new Setting(el).setName(tr("advanced.heading")).setHeading();
		new Setting(el)
			.setName(tr("advanced.copyMarkdown.name"))
			.setDesc(tr("advanced.copyMarkdown.desc"))
			.addButton((b) => b.setButtonText(tr("advanced.copy.button")).onClick(() => void this.plugin.copySettingsMarkdown()));
		new Setting(el)
			.setName(tr("advanced.copySettingsJson.name"))
			.setDesc(tr("advanced.copySettingsJson.desc"))
			.addButton((b) => b.setButtonText(tr("advanced.copy.button")).onClick(() => void this.plugin.copyJson("settings")));
		new Setting(el)
			.setName(tr("advanced.copyStateJson.name"))
			.setDesc(tr("advanced.copyStateJson.desc"))
			.addButton((b) => b.setButtonText(tr("advanced.copy.button")).onClick(() => void this.plugin.copyJson("state")));
		new Setting(el)
			.setName(tr("advanced.idProperty.name"))
			.setDesc(tr("advanced.idProperty.desc"))
			.addText((t) => t.setValue(this.s.idProperty).onChange(async (v) => {
				if (!v.trim()) return;
				this.s.idProperty = v.trim();
				await this.save();
			}));
		new Setting(el)
			.setName(tr("advanced.listIdProperty.name"))
			.addText((t) => t.setValue(this.s.listIdProperty).onChange(async (v) => {
				if (!v.trim()) return;
				this.s.listIdProperty = v.trim();
				await this.save();
			}));
		new Setting(el)
			.setName(tr("advanced.log.name"))
			.setDesc(tr("advanced.log.desc", { limit: SYNC_LOG_LIMIT, command: tr("command.showLog") }))
			.addButton((b) => b.setButtonText(tr("advanced.log.button")).onClick(() => new SyncLogModal(this.app, this.s.syncLog).open()));
		new Setting(el)
			.setName(tr("advanced.linksProperty.name"))
			.setDesc(tr("advanced.linksProperty.desc"))
			.addText((t) => t.setValue(this.s.linksProperty).onChange(async (v) => {
				if (!v.trim()) return;
				this.s.linksProperty = v.trim();
				await this.save();
			}));
		new Setting(el)
			.setName(tr("advanced.reset.name"))
			.setDesc(tr("advanced.reset.desc"))
			.addButton((b) => b.setButtonText(tr("advanced.reset.button")).setWarning().onClick(async () => {
				this.s.records = {};
				this.s.ignoredRemoteIds = [];
				this.plugin.setLastSync(0);
				await this.save();
				new Notice(tr("advanced.reset.done"));
				this.display();
			}));
	}
}
