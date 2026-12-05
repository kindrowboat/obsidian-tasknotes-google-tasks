import { getLanguage, Menu, Notice, Platform, Plugin, setIcon, TAbstractFile, TFile } from "obsidian";
import { refresh, revoke, signIn } from "./google/auth";
import { SignInCancelledError, SignInEndedError } from "./google/authErrors";
import { mergeLegacySecrets, mergeLegacyState, splitLegacyData } from "./migration";
import { TasksApi } from "./google/tasksApi";
import { createSecretsStore, DEFAULT_SECRETS, Secrets, SecretsBackend, SecretsStore, TokensLocation } from "./secretsStore";
import { DEFAULT_KEYCHAIN_NAMES, freeSecretId, KeychainNames } from "./keychainNames";
import { DEFAULT_SETTINGS, PluginSettings } from "./settings";
import { SettingsTab } from "./settingsTab";
import { SyncEngine, SyncSummary } from "./sync/engine";
import { changeMapping, checkNewList, ListResult, MapChange } from "./sync/lists";
import { AVAILABLE_LOCALES, setLocale, t, tCount } from "./i18n";
import { resolveLocale } from "./i18n/resolve";
import { describeSummary, statusView } from "./status";
import { SyncLogModal } from "./syncLogModal";
import { SyncStateStore } from "./syncStateStore";
import { SubtaskDecisionModal } from "./subtaskDecisionModal";
import { appendToLog } from "./sync/model";
import { resolveConfig } from "./tasknotes/config";
import { TaskNoteRepository } from "./tasknotes/repository";
import { errorMessage } from "./util";

const INDEX_WAIT_MS = 10_000;
/** Quiet period after the last local change before a change-triggered sync. */
const CHANGE_DEBOUNCE_MS = 3_000;
/** How long to ignore change events for files the sync itself just wrote. */
const OWN_WRITE_GRACE_MS = 5_000;
/** Local-storage key for this device's last sync time. Kept out of data.json so a sync doesn't rewrite the synced settings file. */
const LAST_SYNC_KEY = "tasknotes-google-tasks:lastSync";

export default class TaskNotesGoogleTasksPlugin extends Plugin {
	settings!: PluginSettings;
	private syncStateStore!: SyncStateStore;
	secrets: Secrets = DEFAULT_SECRETS;
	private secretsStore!: SecretsStore;
	api!: TasksApi;
	private syncing = false;
	/** Google ended the sign-in. Auto syncs pause until the user signs in again, because retrying can never work. */
	signInEnded = false;
	private signInAbort: AbortController | null = null;
	/** True while a sign-in waits for the browser. The settings screen shows a Cancel button then. */
	get signInPending() { return this.signInAbort !== null; }
	/** Parallel API calls share one token refresh. */
	private refreshInFlight: Promise<string> | null = null;
	private intervalId: number | null = null;
	private statusBar!: HTMLElement;
	/** What the last sync did, why it failed outright, and when the next automatic one runs. For the status bar. */
	private lastRun: SyncSummary | null = null;
	private lastFailure: string | null = null;
	private nextAutoSync = 0;
	private changeTimer: number | null = null;
	/** A change arrived during a sync; run again when it finishes. */
	private resyncPending = false;
	/** Path → time until which change events for it are our own writes. */
	private ownWrites = new Map<string, number>();
	private runningEngine: SyncEngine | null = null;
	/** When this device last finished a sync (ms), or 0. Per device, never in data.json. */
	lastSync = 0;
	/** Settings (config + sync state) as last loaded or saved, so a sync that changed nothing doesn't rewrite either file. */
	private savedJson = "";
	/** This computer's hostname, or null on mobile. */
	readonly hostname: string | null = readHostname();

	async onload() {
		this.syncStateStore = new SyncStateStore(this.app.vault.adapter, this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`);
		await this.loadSettings();
		this.applyLocale();
		this.api = new TasksApi(() => this.getAccessToken(), () => this.settings.requestPauseMs);

		this.statusBar = this.addStatusBarItem();
		this.statusBar.addClass("tngt-status");
		this.statusBar.addEventListener("click", (e) => this.openStatusMenu(e));
		this.statusBar.addEventListener("mouseenter", () => this.updateStatusBar()); // so the "next sync in" time is fresh
		this.updateStatusBar();
		// TaskNotes may load after this plugin, so look at its language again when Obsidian is ready.
		this.app.workspace.onLayoutReady(() => { this.applyLocale(); this.updateStatusBar(); });

		// A phone has no status bar, so there the ribbon button opens the same menu and summary.
		this.addRibbonIcon("refresh-cw", t("command.sync"), (e) => (Platform.isMobile ? this.openStatusMenu(e) : void this.sync(true)));
		this.addCommand({ id: "sync", name: t("command.sync"), callback: () => void this.sync(true) });
		this.addCommand({ id: "refresh-lists", name: t("command.refreshLists"), callback: () => void this.refreshLists() });
		this.addCommand({ id: "sign-in", name: t("command.signIn"), callback: () => void this.signIn() });
		this.addCommand({ id: "copy-settings-markdown", name: t("command.copyMarkdown"), callback: () => void this.copySettingsMarkdown() });
		this.addCommand({ id: "sync-only-here", name: t("command.syncOnlyHere"), callback: () => {
			if (this.hostname) void this.setSyncHost(this.hostname);
			else new Notice(t("notice.desktopOnly"));
		} });
		this.addCommand({ id: "sync-anywhere", name: t("command.syncAnywhere"), callback: () => void this.setSyncHost("") });
		this.addCommand({ id: "pending-subtask-decisions", name: t("command.pendingDecisions"), callback: () => this.openSubtaskDecisions() });
		this.addCommand({ id: "show-sync-log", name: t("command.showLog"), callback: () => new SyncLogModal(this.app, this.settings.syncLog).open() });
		this.addCommand({ id: "toggle-status-bar", name: t("command.toggleStatusBar"), callback: () => void this.setStatusBarVisible(!this.settings.showStatusBar) });

		this.addSettingTab(new SettingsTab(this.app, this));

		this.registerEvent(this.app.metadataCache.on("changed", (file) => this.onTaskChanged(file)));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => this.onTaskChanged(file, oldPath)));
		this.registerEvent(this.app.vault.on("delete", (file) => this.onTaskChanged(file)));

		this.app.workspace.onLayoutReady(async () => {
			this.restartInterval();
			if (this.syncHere && this.settings.syncOnStartup && this.secrets.tokens) {
				await this.waitForIndex();
				void this.sync(false);
			}
		});
	}

	onunload() {
		this.clearInterval();
		if (this.changeTimer !== null) window.clearTimeout(this.changeTimer);
	}

	/** Queue a sync after a task note is created, edited, renamed or deleted. */
	private onTaskChanged(file: TAbstractFile, oldPath?: string) {
		if (!this.syncHere || !this.settings.syncOnChange || !this.secrets.tokens) return;
		if (!(file instanceof TFile) || file.extension !== "md") return;
		const now = Date.now();
		if ((this.ownWrites.get(file.path) ?? 0) > now || (oldPath && (this.ownWrites.get(oldPath) ?? 0) > now)) return;
		if (!this.isSyncedTask(file, oldPath)) return;
		if (this.syncing) {
			const touched = this.runningEngine?.touchedPaths;
			if (touched?.has(file.path) || (oldPath && touched?.has(oldPath))) return;
			this.resyncPending = true;
			return;
		}
		this.scheduleChangeSync();
	}

	/** A note we should react to: a task note now, or a note that was linked before (deleted or untagged). */
	private isSyncedTask(file: TFile, oldPath?: string): boolean {
		const known = Object.values(this.settings.records).some((r) => r.path === file.path || r.path === oldPath);
		if (known) return true;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
		const cfg = resolveConfig(this.app, this.settings);
		return new TaskNoteRepository(this.app, cfg, this.settings.idProperty, this.settings.listIdProperty, this.settings.linksProperty).isTaskFrontmatter(fm);
	}

	private scheduleChangeSync() {
		if (this.changeTimer !== null) window.clearTimeout(this.changeTimer);
		this.changeTimer = window.setTimeout(() => {
			this.changeTimer = null;
			void this.sync(false);
		}, CHANGE_DEBOUNCE_MS);
	}

	async loadSettings() {
		const { rest, legacy } = splitLegacyData((await this.loadData()) ?? {});
		const { state, migrated: migratingState } = mergeLegacyState(await this.syncStateStore.load(), legacy);
		this.settings = { ...DEFAULT_SETTINGS, ...rest, ...state, fallback: { ...DEFAULT_SETTINGS.fallback, ...(rest.fallback ?? {}) }, keychainNames: { ...DEFAULT_KEYCHAIN_NAMES, ...(rest.keychainNames ?? {}) } };
		this.savedJson = JSON.stringify(this.settings);
		this.secretsStore = this.makeSecretsStore(this.settings.secretsBackend);
		const { secrets, migrated: migratingSecrets } = mergeLegacySecrets(await this.secretsStore.load(), legacy);
		this.secrets = secrets;
		if (migratingSecrets) await this.saveSecrets();
		if (migratingState || migratingSecrets) await this.saveSettings(); // rewrites data.json without the migrated fields
		const stored = Number(this.loadLocal(LAST_SYNC_KEY));
		this.lastSync = stored > 0 ? stored : 0;
		if (!this.lastSync && this.syncHere && Number(legacy.lastSync) > 0) this.setLastSync(Number(legacy.lastSync));
	}

	/** Record this device's last sync time in local storage. */
	setLastSync(time: number) {
		this.lastSync = time;
		this.saveLocal(LAST_SYNC_KEY, time || null);
	}

	/** Vault-scoped localStorage; `App.loadLocalStorage` needs Obsidian 1.8.7, so fall back for older versions. */
	private loadLocal(key: string): unknown {
		const app = this.app as { loadLocalStorage?: (k: string) => unknown; appId?: string };
		if (typeof app.loadLocalStorage === "function") return app.loadLocalStorage(key);
		try { return JSON.parse(window.localStorage.getItem(`${app.appId ?? ""}-${key}`) ?? "null"); } catch { return null; }
	}

	private saveLocal(key: string, value: unknown) {
		const app = this.app as { saveLocalStorage?: (k: string, v: unknown) => void; appId?: string };
		if (typeof app.saveLocalStorage === "function") return app.saveLocalStorage(key, value);
		const k = `${app.appId ?? ""}-${key}`;
		if (value === null) window.localStorage.removeItem(k);
		else window.localStorage.setItem(k, JSON.stringify(value));
	}

	async saveSettings() {
		const { records, ignoredRemoteIds, pendingSubtaskDecisions, syncLog, listMappings, listCursor, remoteCache, ...config } = this.settings;
		// State first: if we stop between the two writes, the records are saved and data.json still holds a stale copy that the next load ignores.
		await this.syncStateStore.save({ records, ignoredRemoteIds, pendingSubtaskDecisions, syncLog, listMappings, listCursor, remoteCache });
		await this.saveData(config);
		this.savedJson = JSON.stringify(this.settings);
	}

	async saveSecrets() {
		await this.secretsStore.save(this.secrets);
	}

	private pluginDir(): string {
		return this.manifest.dir ?? `.obsidian/plugins/${this.manifest.id}`;
	}

	private makeSecretsStore(backend: SecretsBackend) {
		if (backend === "os" && !this.app.secretStorage) {
			// The vault came from a newer Obsidian (1.11.4 added the Keychain API). Use the file here, and say so.
			new Notice(t("notice.noKeychain"), 15_000);
			backend = "file";
		}
		return createSecretsStore(backend, this.app, this.pluginDir(), () => this.settings.keychainNames, this.settings.tokensLocation);
	}

	/** Move secrets to the other backend (file ↔ Obsidian Keychain) and clear the old one. */
	async setSecretsBackend(backend: SecretsBackend) {
		if (backend === this.settings.secretsBackend) return;
		const oldStore = this.secretsStore;
		if (backend === "os") {
			// Pick names that are free, so another vault's or plugin's keychain entry is never overwritten.
			const read = (id: string) => this.app.secretStorage.getSecret(id);
			const n = this.settings.keychainNames;
			const t = this.secrets.tokens ? JSON.stringify(this.secrets.tokens) : "";
			this.settings.keychainNames = {
				clientId: freeSecretId(n.clientId, this.secrets.clientId, read),
				clientSecret: freeSecretId(n.clientSecret, this.secrets.clientSecret, read),
				tokens: freeSecretId(n.tokens, t, read),
			};
		}
		const newStore = this.makeSecretsStore(backend);
		await newStore.save(this.secrets);
		if (!(oldStore.usesFile && newStore.usesFile)) await oldStore.clear();
		this.secretsStore = newStore;
		this.settings.secretsBackend = backend;
		await this.saveSettings();
	}

	/** With the Keychain, move the sign-in tokens between the Keychain and secrets.json. */
	async setTokensLocation(location: TokensLocation) {
		if (location === this.settings.tokensLocation) return;
		const oldStore = this.secretsStore;
		this.settings.tokensLocation = location;
		const newStore = this.makeSecretsStore(this.settings.secretsBackend);
		try {
			await newStore.save(this.secrets);
		} catch (e) {
			this.settings.tokensLocation = location === "file" ? "keychain" : "file";
			throw e;
		}
		// Both stores that use secrets.json share the file, so clearing the old one would erase what the new one wrote.
		if (!(oldStore.usesFile && newStore.usesFile)) await oldStore.clear();
		this.secretsStore = newStore;
		await this.saveSettings();
	}

	/** Use another Keychain entry for the client ID, client secret or tokens, then read the sign-in from the keychain again. */
	async setKeychainName(key: keyof KeychainNames, id: string) {
		this.settings.keychainNames = { ...this.settings.keychainNames, [key]: id };
		this.secrets = await this.secretsStore.load();
		this.signInEnded = false;
		this.updateStatusBar();
		await this.saveSettings();
	}

	/** Save only if settings differ from what's in data.json/sync-state.json. Every write wakes every device syncing the vault. */
	async saveSettingsIfChanged() {
		if (JSON.stringify(this.settings) !== this.savedJson) await this.saveSettings();
	}

	/** Restart the periodic sync timer from current settings. */
	restartInterval() {
		this.clearInterval();
		this.nextAutoSync = 0;
		if (this.syncHere && this.settings.autoSync) {
			const ms = Math.max(1, Number(this.settings.syncIntervalMinutes) || DEFAULT_SETTINGS.syncIntervalMinutes) * 60_000;
			this.nextAutoSync = Date.now() + ms;
			this.intervalId = window.setInterval(() => {
				this.nextAutoSync = Date.now() + ms;
				void this.sync(false);
			}, ms);
			this.registerInterval(this.intervalId);
		}
		this.updateStatusBar();
	}

	private clearInterval() {
		if (this.intervalId !== null) window.clearInterval(this.intervalId);
		this.intervalId = null;
	}

	/** Wait (bounded) for the metadata cache to finish indexing so no task note looks missing. */
	private waitForIndex(): Promise<void> {
		return new Promise((resolve) => {
			const timer = window.setTimeout(done, INDEX_WAIT_MS);
			const ref = this.app.metadataCache.on("resolved", done);
			const self = this;
			function done() {
				window.clearTimeout(timer);
				self.app.metadataCache.offref(ref);
				resolve();
			}
		});
	}

	async getAccessToken(): Promise<string> {
		const t = this.secrets.tokens;
		if (!t) throw new Error("Not signed in to Google.");
		if (Date.now() < t.expiresAt) return t.accessToken;
		if (!this.refreshInFlight) {
			this.refreshInFlight = this.refreshTokens(t).finally(() => { this.refreshInFlight = null; });
		}
		return this.refreshInFlight;
	}

	private async refreshTokens(t: NonNullable<typeof this.secrets.tokens>): Promise<string> {
		const fresh = await refresh(this.client(), t);
		this.secrets.tokens = fresh;
		await this.saveSecrets();
		this.signInEnded = false;
		return fresh.accessToken;
	}

	/** Tell the user once (or on a manual sync) why syncing stopped, and pause the automatic syncs. */
	private handleSignInEnded(e: SignInEndedError, interactive: boolean) {
		const first = !this.signInEnded;
		this.signInEnded = true;
		console.error(`[tasknotes-google-tasks] ${e.message}`);
		if (first || interactive) new Notice(`Google Tasks: ${e.message}`, 30_000);
	}

	private client() {
		return { clientId: this.secrets.clientId.trim(), clientSecret: this.secrets.clientSecret.trim() };
	}

	/** Stop waiting for the browser. Closing the Google tab does not tell the plugin, so the user cancels here. */
	cancelSignIn() {
		this.signInAbort?.abort();
	}

	async signIn() {
		this.cancelSignIn();
		const abort = new AbortController();
		this.signInAbort = abort;
		try {
			new Notice(t("notice.signInOpening"));
			const tokens = await signIn(this.client(), abort.signal);
			this.secrets.tokens = tokens;
			await this.saveSecrets();
			this.signInEnded = false;
			this.updateStatusBar();
			new Notice(t("notice.signedIn"));
			await this.refreshLists();
		} catch (e) {
			if (e instanceof SignInCancelledError) new Notice(t("notice.signInCancelled"));
			else new Notice(t("notice.signInFailed", { error: errorMessage(e) }), 10_000);
		} finally {
			if (this.signInAbort === abort) this.signInAbort = null;
		}
	}

	async signOut() {
		if (this.secrets.tokens) await revoke(this.secrets.tokens).catch(() => {});
		this.secrets.tokens = null;
		await this.saveSecrets();
	}

	/**
	 * Automation API. A script calls these through the Obsidian CLI, for example
	 * obsidian eval code="app.plugins.plugins['tasknotes-google-tasks'].createList('work', 'Trabalho')".
	 * Each one returns a result, because commands print nothing. scripts/tngt-lists.mjs wraps them and
	 * docs/AUTOMATION.md explains them for a script or an agent.
	 */

	/** Create a Google list and map it to a context, now. The title defaults to the context name. */
	async createList(context: string, title = ""): Promise<ListResult & { list?: { id: string; title: string; context: string } }> {
		const done = (r: ListResult & { list?: { id: string; title: string; context: string } }) => {
			new Notice(r.message, r.ok ? 5_000 : 10_000);
			return r;
		};
		if (!this.secrets.tokens) return done({ ok: false, message: "Sign in to Google first." });
		if (this.syncing) return done({ ok: false, message: "A sync is running. Try again when it ends." });
		try {
			const engine = new SyncEngine(this.app, this.api, this.settings, (m) => console.debug(`[tasknotes-google-tasks] ${m}`));
			await engine.refreshLists(); // so the check sees the lists Google has now
			const check = checkNewList(this.settings.listMappings, context, title);
			if (!check.ok) return done({ ok: false, message: check.message });
			const m = await engine.createList(check.list!);
			await this.saveSettings();
			return done({ ok: true, message: `Created the Google list "${m.listTitle}" for the context "${m.context}".`, list: { id: m.listId, title: m.listTitle, context: m.context } });
		} catch (e) {
			return done({ ok: false, message: `Could not create the list: ${errorMessage(e)}` });
		}
	}

	/** Change the context or the sync switch of an existing list. Call refreshLists() first to see new lists. */
	async mapList(change: MapChange): Promise<ListResult> {
		if (this.syncing) return { ok: false, message: "A sync is running. Try again when it ends." };
		const r = changeMapping(this.settings.listMappings, change);
		if (r.ok) {
			this.settings.listMappings = r.mappings;
			await this.saveSettings();
		}
		return { ok: r.ok, message: r.message };
	}

	/** Run a sync now and return what it did. A script cannot read the notices, so this returns the summary. */
	async runSync(): Promise<ListResult & { summary?: SyncSummary }> {
		if (this.syncing) return { ok: false, message: "A sync is already running." };
		if (!this.secrets.tokens) return { ok: false, message: "Sign in to Google first." };
		const summary = await this.sync(true);
		if (!summary) return { ok: false, message: this.signInEnded ? "Google ended the sign-in. Sign in again in the settings." : "The sync did not run." };
		return { ok: summary.errors.length === 0, message: describeSummary(summary, true), summary };
	}

	/** The lists as the plugin knows them, with their contexts. Call refreshLists() first for Google's current lists. */
	getLists() {
		return this.settings.listMappings.map((m) => ({ id: m.listId, title: m.listTitle, context: m.context, enabled: m.enabled, present: m.present }));
	}

	async refreshLists() {
		try {
			await new SyncEngine(this.app, this.api, this.settings).refreshLists();
			await this.saveSettings();
			new Notice(tCount("notice.foundLists", this.settings.listMappings.filter((m) => m.present).length));
		} catch (e) {
			new Notice(t("notice.listsFailed", { error: errorMessage(e) }), 10_000);
		}
	}

	/** Whether automatic syncs run here: no computer is chosen, or this is the chosen one. */
	get syncHere(): boolean {
		const host = this.settings.syncHost.trim();
		return !host || host === this.hostname;
	}

	/** Choose the one computer that syncs automatically; "" means every device. */
	async setSyncHost(host: string, quiet = false) {
		this.settings.syncHost = host;
		await this.saveSettings();
		this.restartInterval();
		if (!this.syncHere && this.changeTimer !== null) {
			window.clearTimeout(this.changeTimer);
			this.changeTimer = null;
		}
		this.updateStatusBar();
		if (!quiet) new Notice(host ? t("notice.onlyHost", { host }) : t("notice.everyDevice"));
	}

	/** `interactive` syncs (command, ribbon, button) run even when automatic sync is paused on this device. */
	async sync(interactive: boolean): Promise<SyncSummary | null> {
		if (!interactive && !this.syncHere) return null;
		if (!interactive && this.signInEnded) return null;
		if (this.syncing) {
			if (interactive) new Notice(t("notice.syncRunning"));
			return null;
		}
		if (!this.secrets.tokens) {
			if (interactive) new Notice(t("notice.signInFirst"));
			return null;
		}
		this.syncing = true;
		this.resyncPending = false;
		this.updateStatusBar("syncing…");
		const engine = new SyncEngine(this.app, this.api, this.settings, (m) => console.debug(`[tasknotes-google-tasks] ${m}`));
		this.runningEngine = engine;
		try {
			const s = await engine.run();
			this.lastRun = s;
			this.lastFailure = null;
			this.setLastSync(Date.now());
			this.settings.syncLog = appendToLog(this.settings.syncLog, s, this.lastSync);
			await this.saveSettingsIfChanged();
			await this.askNewSubtaskDecisions();
			const changed = s.pushed + s.pulled + s.createdLocal + s.createdRemote + s.deletedLocal + s.deletedRemote + s.completedRemote;
			if (s.errors.length) {
				new Notice(tCount("notice.syncErrors", s.errors.length), 10_000);
				console.warn("[tasknotes-google-tasks] sync errors", s.errors);
			} else if (interactive || changed) {
				new Notice(describeSummary(s));
			}
			return s;
		} catch (e) {
			if (e instanceof SignInEndedError) {
				this.handleSignInEnded(e, interactive);
				return null;
			}
			// Log text, not the Error object: log collectors such as Logstravaganza serialize an Error as "{}".
			this.lastFailure = errorMessage(e);
			console.error(`[tasknotes-google-tasks] sync failed: ${errorMessage(e)}${e instanceof Error && e.stack ? `\n${e.stack}` : ""}`);
			new Notice(t("notice.syncFailed", { error: errorMessage(e) }), 10_000);
			return null;
		} finally {
			this.syncing = false;
			this.runningEngine = null;
			const until = Date.now() + OWN_WRITE_GRACE_MS;
			for (const [path, t] of this.ownWrites) if (t <= Date.now()) this.ownWrites.delete(path);
			for (const path of engine.touchedPaths) this.ownWrites.set(path, until);
			this.updateStatusBar();
			if (this.resyncPending) {
				this.resyncPending = false;
				this.scheduleChangeSync();
			}
		}
	}

	/** Show the "Ask" window once for questions the last sync raised. */
	private async askNewSubtaskDecisions() {
		const fresh = Object.values(this.settings.pendingSubtaskDecisions).filter((p) => !p.answer && !p.asked);
		if (!fresh.length) return;
		for (const p of fresh) p.asked = true;
		await this.saveSettings();
		this.openSubtaskDecisions();
	}

	openSubtaskDecisions() {
		const pending = this.settings.pendingSubtaskDecisions;
		const open = Object.keys(pending).filter((id) => !pending[id].answer);
		if (!open.length) {
			new Notice(t("notice.noDecisions"));
			return;
		}
		new SubtaskDecisionModal(this.app, open.map((id) => ({ id, ...pending[id] })), async (id, answer) => {
			if (pending[id]) pending[id].answer = answer;
			await this.saveSettings();
		}, () => void this.sync(true)).open();
	}

	/** Copy the settings with their hints and values to the clipboard, for a chat or an agent. Holds no secret. */
	async copySettingsMarkdown() {
		await navigator.clipboard.writeText(new SettingsTab(this.app, this).toMarkdown());
		new Notice(t("notice.copiedMarkdown"));
	}

	/**
	 * Copy one of the two JSON files the plugin writes, from memory, to the clipboard.
	 * "settings" is what data.json holds (the keychain entry names, never a secret).
	 * "state" is what sync-state.json holds: the links, the ignored IDs, the pending questions, the log and the list mappings.
	 * secrets.json is never offered.
	 */
	async copyJson(which: "settings" | "state") {
		const { records, ignoredRemoteIds, pendingSubtaskDecisions, syncLog, listMappings, listCursor, remoteCache, ...config } = this.settings;
		const data = which === "settings" ? config : { records, ignoredRemoteIds, pendingSubtaskDecisions, syncLog, listMappings, listCursor };
		await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
		new Notice(t(which === "settings" ? "notice.copiedSettingsJson" : "notice.copiedStateJson"));
	}

	/** Pick the language: this plugin's setting, which can follow TaskNotes or the system. Command names change at the next reload. */
	applyLocale() {
		const tn = (this.app as unknown as { plugins?: { plugins?: Record<string, any> } }).plugins?.plugins?.tasknotes;
		const taskNotes: string | undefined = tn?.i18n?.getCurrentLocale?.() ?? tn?.settings?.uiLanguage;
		// "Same as Obsidian" (the "system" choice, called System default in TaskNotes) is the Obsidian language. The browser languages are only a fallback.
		let obsidian = "";
		try { obsidian = getLanguage(); } catch { /* an Obsidian older than 1.8 has no getLanguage */ }
		setLocale(resolveLocale(this.settings.uiLanguage, taskNotes, obsidian ? [obsidian] : [...(navigator.languages ?? []), navigator.language], AVAILABLE_LOCALES));
	}

	refreshStatusBar() {
		this.updateStatusBar();
	}

	async setStatusBarVisible(visible: boolean) {
		this.settings.showStatusBar = visible;
		await this.saveSettings();
		this.updateStatusBar();
	}

	/** Shown only on a device that syncs automatically. The sync time is this device's own. */
	private updateStatusBar(busyText?: string) {
		this.statusBar.toggle(this.settings.showStatusBar && this.syncHere);
		const v = this.statusView(busyText);
		this.statusBar.empty();
		this.statusBar.removeClass("tngt-tone-normal", "tngt-tone-muted", "tngt-tone-warn", "tngt-tone-error");
		this.statusBar.addClass(`tngt-tone-${v.tone}`);
		if (this.settings.statusBarStyle !== "text") {
			const icon = this.statusBar.createSpan({ cls: "tngt-status-icon" });
			setIcon(icon, v.icon);
			icon.toggleClass("tngt-spin", v.spin);
		}
		if (v.text) this.statusBar.createSpan({ text: v.text, cls: "tngt-status-text" });
		// The first line names the plugin, because the icon style has no text to say whose status this is.
		this.statusBar.setAttr("aria-label", [this.manifest.name, ...v.lines, t("status.clickForOptions")].join("\n"));
	}

	private statusView(busyText?: string) {
		return statusView({
			now: Date.now(),
			signedIn: !!this.secrets.tokens,
			signInEnded: this.signInEnded,
			syncing: this.syncing,
			autoSync: this.settings.autoSync,
			lastSync: this.lastSync,
			nextAutoSync: this.nextAutoSync,
			lastRun: this.lastRun,
			lastFailure: this.lastFailure,
			pendingDecisions: Object.keys(this.settings.pendingSubtaskDecisions).length,
			busyText,
		}, this.settings.statusBarStyle);
	}

	/** The menu behind the status bar (and, on a phone, the ribbon button): the summary, then the actions. */
	private openStatusMenu(e: MouseEvent) {
		const v = this.statusView();
		const menu = new Menu();
		// The first line names the plugin. A phone has no tooltip, so it also gets the summary.
		for (const line of Platform.isMobile ? [this.manifest.name, ...v.lines] : [this.manifest.name]) menu.addItem((i) => i.setTitle(line).setDisabled(true));
		menu.addSeparator();
		const needsSignIn = !this.secrets.tokens || this.signInEnded;
		if (needsSignIn) menu.addItem((i) => i.setTitle(t("menu.signIn")).setIcon("log-in").onClick(() => void this.signIn()));
		else menu.addItem((i) => i.setTitle(t("menu.syncNow")).setIcon("refresh-cw").setDisabled(this.syncing).onClick(() => void this.sync(true)));
		const pending = Object.keys(this.settings.pendingSubtaskDecisions).length;
		if (pending) menu.addItem((i) => i.setTitle(tCount("menu.decide", pending)).setIcon("help-circle").onClick(() => this.openSubtaskDecisions()));
		menu.addItem((i) => i.setTitle(t("menu.showLog")).setIcon("scroll-text").onClick(() => new SyncLogModal(this.app, this.settings.syncLog).open()));
		if (this.syncHere) {
			menu.addItem((i) => i
				.setTitle(this.settings.autoSync ? t("menu.pause") : t("menu.resume"))
				.setIcon(this.settings.autoSync ? "pause" : "play")
				.onClick(async () => {
					this.settings.autoSync = !this.settings.autoSync;
					await this.saveSettings();
					this.restartInterval();
				}));
		}
		menu.addItem((i) => i.setTitle(t("menu.openSettings")).setIcon("settings").onClick(() => {
			const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
			setting?.open();
			setting?.openTabById(this.manifest.id);
		}));
		menu.showAtMouseEvent(e);
	}
}

function readHostname(): string | null {
	if (!Platform.isDesktopApp) return null;
	try {
		const os = (window as unknown as { require: (m: string) => { hostname(): string } }).require("os");
		return os.hostname() || null;
	} catch {
		return null;
	}
}
