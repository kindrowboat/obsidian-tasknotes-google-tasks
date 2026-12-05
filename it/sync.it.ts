// Integration test: runs the real SyncEngine against real Google Tasks, with an in-memory vault.
// It creates two throwaway lists, maps only those, and deletes them at the end, so no other list is read or touched.
// Usage: npx tsx --tsconfig it/tsconfig.json it/sync.it.ts <path to the plugin's secrets.json (or an older data.json that still holds the sign-in)>
// Never prints secrets.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TFile, TFolder } from "obsidian";
import type { App } from "obsidian";
import { refresh } from "../src/google/auth";
import { SignInEndedError } from "../src/google/authErrors";
import { TasksApi, type GoogleTask } from "../src/google/tasksApi";
import { DEFAULT_SETTINGS, type PluginSettings } from "../src/settings";
import { SyncEngine, type SyncSummary } from "../src/sync/engine";
import { appendToLog } from "../src/sync/model";

// ---- Credentials --------------------------------------------------------------

const dataPath = process.argv[2];
if (!dataPath) throw new Error("usage: tsx --tsconfig it/tsconfig.json it/sync.it.ts <data.json>");
const creds = JSON.parse(readFileSync(dataPath, "utf8"));
let token = "";
async function accessToken(): Promise<string> {
	if (token) return token;
	const res = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: creds.tokens.refreshToken, grant_type: "refresh_token" }),
	});
	if (!res.ok) throw new Error(`token refresh failed: HTTP ${res.status}`);
	return (token = (await res.json()).access_token);
}
const api = new TasksApi(accessToken);

// ---- In-memory vault ----------------------------------------------------------

const FM_RE = /^---\n([\s\S]*?)\n---\n?/;
type Fm = Record<string, unknown>;
// Frontmatter as one `key: <JSON>` line per key: valid YAML, and trivial to read back.
const parseFm = (content: string): Fm | undefined => {
	const m = FM_RE.exec(content);
	if (!m) return undefined;
	const fm: Fm = {};
	for (const line of m[1].split("\n")) {
		const i = line.indexOf(": ");
		if (i > 0) fm[line.slice(0, i)] = JSON.parse(line.slice(i + 2));
	}
	return fm;
};
const bodyOf = (content: string) => content.replace(FM_RE, "");
const withFm = (fm: Fm, body: string) =>
	`---\n${Object.entries(fm).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n")}\n---\n${body}`;

class Vault {
	files = new Map<string, { file: TFile; content: string }>();
	folders = new Set<string>();

	private entry(path: string) {
		const e = this.files.get(path);
		if (!e) throw new Error(`no file ${path}`);
		return e;
	}
	private makeFile(path: string): TFile {
		const f = new TFile();
		this.setPath(f, path);
		return f;
	}
	private setPath(f: TFile, path: string) {
		f.path = path;
		f.name = path.split("/").pop()!;
		f.basename = f.name.replace(/\.md$/, "");
		const folder = new TFolder();
		folder.path = path.split("/").slice(0, -1).join("/");
		f.parent = folder;
	}
	write(path: string, content: string, mtime = Date.now()) {
		const e = this.files.get(path) ?? { file: this.makeFile(path), content: "" };
		e.content = content;
		e.file.stat = { mtime, ctime: mtime, size: content.length };
		this.files.set(path, e);
		return e.file;
	}
	read(path: string) { return this.entry(path).content; }

	app = {
		vault: {
			getMarkdownFiles: () => [...this.files.values()].map((e) => e.file),
			cachedRead: async (f: TFile) => this.entry(f.path).content,
			read: async (f: TFile) => this.entry(f.path).content,
			create: async (path: string, content: string) => {
				if (this.files.has(path)) throw new Error(`exists: ${path}`);
				return this.write(path, content);
			},
			process: async (f: TFile, fn: (c: string) => string) => { this.write(f.path, fn(this.entry(f.path).content)); },
			getAbstractFileByPath: (p: string) => {
				if (this.files.has(p)) return this.files.get(p)!.file;
				if (this.folders.has(p)) { const d = new TFolder(); d.path = p; return d; }
				return null;
			},
			createFolder: async (p: string) => { this.folders.add(p); },
		},
		metadataCache: {
			getFileCache: (f: TFile) => { const e = this.files.get(f.path); return e ? { frontmatter: parseFm(e.content) } : null; },
			getFirstLinkpathDest: (lp: string) =>
				[...this.files.values()].find((e) => e.file.basename === lp || e.file.path.replace(/\.md$/, "") === lp)?.file ?? null,
		},
		fileManager: {
			processFrontMatter: async (f: TFile, fn: (fm: Fm) => void) => {
				const content = this.entry(f.path).content;
				const fm = parseFm(content) ?? {};
				fn(fm);
				this.write(f.path, withFm(fm, bodyOf(content)));
			},
			renameFile: async (f: TFile, target: string) => {
				const e = this.entry(f.path);
				this.files.delete(f.path);
				this.setPath(e.file, target);
				this.files.set(target, e);
			},
			trashFile: async (f: TFile) => { this.files.delete(f.path); },
		},
	};
}

// ---- Test context -------------------------------------------------------------

const stamp = Date.now();
let A = "", B = "";

class Ctx {
	vault = new Vault();
	settings: PluginSettings;
	logs: string[] = [];
	last!: SyncSummary;

	constructor(overrides: Partial<PluginSettings> = {}) {
		this.settings = {
			...structuredClone(DEFAULT_SETTINGS),
			useTaskNotesSettings: false,
			listMappings: [
				{ listId: A, listTitle: "A", context: "ita", enabled: true, present: true },
				{ listId: B, listTitle: "B", context: "itb", enabled: true, present: true },
			],
			...overrides,
		};
		this.settings.fallback = { ...this.settings.fallback, tasksFolder: "Tasks" };
	}

	async sync(allowErrors = false): Promise<SyncSummary> {
		const engine = new SyncEngine(this.vault.app as unknown as App, api, this.settings, (m) => this.logs.push(m));
		this.last = await engine.run();
		this.settings.syncLog = appendToLog(this.settings.syncLog, this.last, Date.now());
		if (!allowErrors) assert.deepEqual(this.last.errors, [], "sync errors");
		return this.last;
	}

	path(title: string) { return `Tasks/${title}.md`; }
	has(title: string) { return this.vault.files.has(this.path(title)); }
	fm(title: string): Fm { return parseFm(this.vault.read(this.path(title)))!; }
	body(title: string) { return bodyOf(this.vault.read(this.path(title))); }

	note(title: string, fm: Fm = {}, body = "", mtime = Date.now()) {
		this.vault.write(this.path(title), withFm({ tags: ["task"], status: "open", priority: "normal", contexts: ["ita"], ...fm }, body), mtime);
	}
	edit(title: string, patch: Fm, body?: string, mtime = Date.now()) {
		const content = this.vault.read(this.path(title));
		const fm = { ...parseFm(content), ...patch, dateModified: new Date(mtime).toISOString() };
		this.vault.write(this.path(title), withFm(fm, body ?? bodyOf(content)), mtime);
	}
	trash(title: string) { this.vault.files.delete(this.path(title)); }
}

async function google(title: string): Promise<{ task: GoogleTask; list: string } | undefined> {
	for (const list of [A, B]) {
		const t = (await api.listTasks(list)).find((x) => x.title === title && !x.deleted);
		if (t) return { task: t, list };
	}
	return undefined;
}
async function gtask(title: string) {
	const g = await google(title);
	assert.ok(g, `Google task "${title}" exists`);
	return g;
}
async function subtask(list: string, title: string, parentId: string) {
	const t = await api.insertTask(list, { title });
	await api.setParent(list, t.id, parentId);
	return t;
}
async function clearLists() {
	for (const list of [A, B]) {
		for (const t of await api.listTasks(list)) {
			if (!t.deleted && !t.parent) await api.deleteTask(list, t.id).catch(() => {});
		}
	}
}

// ---- Scenarios ----------------------------------------------------------------

type Scenario = [name: string, fn: () => Promise<void>];
const scenarios: Scenario[] = [];
const test = (name: string, fn: (c: Ctx) => Promise<void>, overrides?: Partial<PluginSettings>) =>
	scenarios.push([name, async () => { const c = new Ctx(overrides); current = c; await fn(c); }]);
let current: Ctx | undefined;

test("Google → Obsidian: a new Google task becomes a note", async (c) => {
	const t = await api.insertTask(A, { title: "Pull me", due: "2026-12-20T00:00:00.000Z", notes: "hello from google" });
	await c.sync();
	assert.ok(c.has("Pull me"));
	const fm = c.fm("Pull me");
	assert.equal(fm.due, "2026-12-20");
	assert.deepEqual(fm.contexts, ["ita"]);
	assert.equal(fm.googleTaskId, t.id);
	assert.match(c.body("Pull me"), /hello from google/);
});

test("Obsidian → Google: a new note becomes a Google task", async (c) => {
	c.note("Push me", { due: "2026-12-21" }, "body from obsidian\n");
	await c.sync();
	const g = await gtask("Push me");
	assert.equal(g.list, A);
	assert.equal(g.task.due?.slice(0, 10), "2026-12-21");
	assert.match(g.task.notes ?? "", /body from obsidian/);
	assert.equal(c.fm("Push me").googleTaskId, g.task.id);
});

test("Edits flow both ways", async (c) => {
	c.note("Edit me");
	await c.sync();
	c.edit("Edit me", { status: "done" });
	await c.sync();
	assert.equal((await gtask("Edit me")).task.status, "completed", "completed in Google");
	const g = await gtask("Edit me");
	await api.patchTask(A, g.task.id, { title: "Edited in Google", status: "needsAction" });
	await c.sync();
	assert.ok(c.has("Edited in Google"), "renamed from Google");
	assert.equal(c.fm("Edited in Google").status, "open", "reopened from Google");
});

test("Changing the context moves the task to the other list, keeping its ID", async (c) => {
	c.note("Move me");
	await c.sync();
	const before = await gtask("Move me");
	c.edit("Move me", { contexts: ["itb"] });
	await c.sync();
	const after = await gtask("Move me");
	assert.equal(after.list, B);
	assert.equal(after.task.id, before.task.id);
});

for (const [policy, localNewer, winner] of [["newest", false, "google"], ["newest", true, "obsidian"], ["obsidian", false, "obsidian"], ["google", true, "google"]] as const) {
	test(`Both sides changed, policy "${policy}", ${localNewer ? "Obsidian" : "Google"} edited last: ${winner} wins`, async (c) => {
		c.note("Conflict", {}, "original\n", Date.now() - 3_600_000);
		await c.sync();
		const g = await gtask("Conflict");
		const localTime = localNewer ? Date.now() + 3_600_000 : Date.now() - 1_800_000;
		c.edit("Conflict", {}, "edited in obsidian\n", localTime);
		await api.patchTask(A, g.task.id, { notes: "edited in google" });
		await c.sync();
		const expected = winner === "google" ? /edited in google/ : /edited in obsidian/;
		assert.match(c.body("Conflict"), expected, "note");
		assert.match((await gtask("Conflict")).task.notes ?? "", expected, "Google");
	}, { conflictPolicy: policy });
}

test("Sync log: a run that changed something is logged, a no-op run isn't", async (c) => {
	c.note("Logged");
	const s = await c.sync();
	assert.ok(s.events.length > 0, "events recorded");
	assert.equal(c.settings.syncLog.length, 1);
	await c.sync();
	assert.equal(c.last.events.length, 0, "second sync changes nothing");
	assert.equal(c.settings.syncLog.length, 1, "and adds no log entry");
});

test("Deleting a note deletes its Google task (default)", async (c) => {
	c.note("Delete me");
	await c.sync();
	c.trash("Delete me");
	await c.sync();
	assert.equal(await google("Delete me"), undefined);
});

// Reading only changes. A steady state: one more sync absorbs this sync's own writes, then the cursor is set just before now (as the probe showed, Google needs a small margin).
const quiet = async (c: Ctx) => {
	await c.sync();
	await new Promise((r) => setTimeout(r, 3000));
	for (const e of Object.values(c.settings.remoteCache)) e.cursor = Date.now() - 1500;
};

test("Only changes: a Google edit is pulled, a Google delete trashes the note, a note edit is pushed, untouched tasks stay", async (c) => {
	c.note("Keep"); c.note("Edit remote"); c.note("Delete remote"); c.note("Edit local");
	await c.sync();
	assert.equal(Object.keys(c.settings.remoteCache).length, 2, "both mapped lists are remembered");
	await quiet(c);
	await api.patchTask(A, (await gtask("Edit remote")).task.id, { title: "Edited in Google" });
	await api.deleteTask(A, (await gtask("Delete remote")).task.id);
	c.edit("Edit local", { priority: "high" });
	await c.sync();
	assert.ok(c.has("Edited in Google") && !c.has("Edit remote"), "the Google edit came to the note");
	assert.ok(!c.has("Delete remote"), "the Google delete trashed the note");
	assert.equal(c.fm("Edit local").priority, "high");
	assert.ok(c.has("Keep"), "an untouched task stays");
	assert.ok(await google("Keep"), "and is still in Google");
	await c.sync();
	assert.equal(c.last.events.length, 0, "a quiet sync changes nothing");
}, { fetchMode: "changed" });

test("Only changes: a task that is not in the cache yet is created as a note", async (c) => {
	c.note("Seed");
	await c.sync();
	await quiet(c);
	await api.insertTask(A, { title: "Born in Google" });
	await c.sync();
	assert.ok(c.has("Born in Google"));
}, { fetchMode: "changed" });

test("Only changes: a failed change read falls back to the whole list", async (c) => {
	c.note("Seed2");
	await c.sync();
	await api.insertTask(A, { title: "Missed" });
	c.settings.remoteCache[A].cursor = Number.NaN; // An invalid time makes Google refuse the change read.
	await c.sync();
	assert.ok(c.has("Missed"), "the whole list was read after the failure");
}, { fetchMode: "changed" });

test("Only changes: a whole read is due when the last one is old", async (c) => {
	c.note("Seed3");
	await c.sync();
	await quiet(c);
	const id = await api.insertTask(A, { title: "Old and quiet" });
	await api.patchTask(A, id.id, { title: "Old and quiet" }); // Changed before the cursor, so only a whole read sees it.
	for (const e of Object.values(c.settings.remoteCache)) e.cursor = Date.now() + 3_600_000;
	await c.sync();
	assert.ok(!c.has("Old and quiet"), "a change read skips it");
	for (const e of Object.values(c.settings.remoteCache)) e.fullAt = 0;
	await c.sync();
	assert.ok(c.has("Old and quiet"), "a whole read finds it");
}, { fetchMode: "changed" });

test("Deleting a note can complete its Google task instead, and it isn't re-imported", async (c) => {
	c.note("Complete me");
	await c.sync();
	const id = (await gtask("Complete me")).task.id;
	c.trash("Complete me");
	await c.sync();
	assert.equal((await gtask("Complete me")).task.status, "completed");
	assert.ok(c.settings.ignoredRemoteIds.includes(id));
	await c.sync();
	assert.ok(!c.has("Complete me"), "not re-imported");
}, { remoteDeleteAction: "complete", includeCompletedOnLink: true });

async function parentWithSubtask(c: Ctx) {
	const p = await api.insertTask(A, { title: "Parent" });
	const s = await subtask(A, "Child", p.id);
	await c.sync();
	assert.ok(c.has("Parent") && c.has("Child"));
	return { p, s };
}

test("Google subtasks get a projects link to the parent's note (Google → Obsidian, default)", async (c) => {
	await parentWithSubtask(c);
	assert.deepEqual(c.fm("Child").projects, ["[[Parent]]"]);
	assert.equal(c.fm("Parent").projects, undefined);
});

test("Completing a parent, Google's default: the subtask is completed too", async (c) => {
	await parentWithSubtask(c);
	c.edit("Parent", { status: "done" });
	await c.sync();
	assert.equal((await gtask("Child")).task.status, "completed");
	await c.sync();
	assert.equal(c.fm("Child").status, "done", "subtask note follows");
});

test("Completing a parent, un-nest: the subtask moves to the top level and stays open", async (c) => {
	await parentWithSubtask(c);
	c.edit("Parent", { status: "done" });
	await c.sync();
	const child = (await gtask("Child")).task;
	assert.equal((await gtask("Parent")).task.status, "completed");
	assert.equal(child.status, "needsAction");
	assert.equal(child.parent, undefined);
}, { parentCompleteAction: "unnest" });

test("Completing a parent, hold: the parent stays open in Google until its subtasks are done", async (c) => {
	await parentWithSubtask(c);
	c.edit("Parent", { status: "done" });
	await c.sync();
	assert.equal((await gtask("Parent")).task.status, "needsAction", "held in Google");
	assert.equal(c.fm("Parent").status, "done", "note not reopened");
	await c.sync();
	assert.equal(c.fm("Parent").status, "done", "still not reopened on the next sync");
	c.edit("Child", { status: "done" });
	await c.sync();
	await c.sync();
	assert.equal((await gtask("Parent")).task.status, "completed", "completed once the subtask is done");
}, { parentCompleteAction: "hold" });

test("Completing a parent, ask: held with a pending question, then the answer applies", async (c) => {
	const { p } = await parentWithSubtask(c);
	c.edit("Parent", { status: "done" });
	await c.sync();
	assert.equal(c.settings.pendingSubtaskDecisions[p.id]?.kind, "complete");
	assert.equal((await gtask("Parent")).task.status, "needsAction");
	c.settings.pendingSubtaskDecisions[p.id].answer = "unnest";
	await c.sync();
	assert.equal((await gtask("Parent")).task.status, "completed");
	assert.equal((await gtask("Child")).task.parent, undefined);
	assert.equal(c.settings.pendingSubtaskDecisions[p.id], undefined, "question cleared");
}, { parentCompleteAction: "ask" });

test("Deleting a parent, Google's default: the subtask is deleted and its note trashed", async (c) => {
	await parentWithSubtask(c);
	c.trash("Parent");
	await c.sync();
	assert.equal(await google("Child"), undefined);
	await c.sync();
	assert.ok(!c.has("Child"), "subtask note trashed");
}, { includeCompletedOnLink: true });

test("Deleting a parent, un-nest: the subtask survives at the top level", async (c) => {
	await parentWithSubtask(c);
	c.trash("Parent");
	await c.sync();
	await c.sync();
	const child = (await gtask("Child")).task;
	assert.equal(child.parent, undefined);
	assert.ok(c.has("Child"));
}, { parentDeleteAction: "unnest" });

test("Moving a parent to another list, Google's default: the subtask moves along", async (c) => {
	await parentWithSubtask(c);
	c.edit("Parent", { contexts: ["itb"] });
	await c.sync();
	assert.equal((await gtask("Child")).list, B);
	await c.sync();
	assert.deepEqual(c.fm("Child").contexts, ["itb"], "subtask note gets the new context");
});

test("Moving a parent to another list, un-nest: the subtask stays in the old list", async (c) => {
	await parentWithSubtask(c);
	c.edit("Parent", { contexts: ["itb"] });
	await c.sync();
	const child = await gtask("Child");
	assert.equal(child.list, A);
	assert.equal(child.task.parent, undefined);
	assert.equal((await gtask("Parent")).list, B);
}, { parentMoveAction: "unnest" });

test("Subtask links both ways", async (c) => {
	const x = await api.insertTask(A, { title: "X" });
	await api.insertTask(A, { title: "Y" });
	await subtask(A, "Z", x.id);
	const w = await api.insertTask(A, { title: "W" });
	await api.patchTask(A, w.id, { status: "completed" });
	await api.insertTask(A, { title: "V" });
	await c.sync();
	await c.sync();
	assert.equal((await gtask("Z")).task.parent, x.id, "first sight: Google's nesting adopted, not flattened");
	assert.deepEqual(c.fm("Z").projects, ["[[X]]"]);

	c.edit("Y", { projects: ["[[X]]"] });
	await c.sync();
	assert.equal((await gtask("Y")).task.parent, x.id, "link in Obsidian nests in Google");

	c.edit("Y", { projects: [] });
	await c.sync();
	assert.equal((await gtask("Y")).task.parent, undefined, "removing the link un-nests");

	await api.setParent(A, (await gtask("Y")).task.id, x.id);
	await c.sync();
	assert.deepEqual(c.fm("Y").projects, ["[[X]]"], "nesting in Google adds the link");

	await api.moveToTopLevel(A, (await gtask("Y")).task.id);
	await c.sync();
	assert.deepEqual(c.fm("Y").projects, [], "un-nesting in Google removes the link");

	c.edit("V", { projects: ["[[W]]"] });
	await c.sync();
	assert.equal((await gtask("V")).task.parent, undefined, "never nested under a completed parent");
}, { subtaskLinkMode: "both", includeCompletedOnLink: true });

test("Order by priority: Google's order follows priority, then date", async (c) => {
	c.note("Low", { priority: "low" });
	c.note("High", { priority: "high" });
	c.note("Normal later", { due: "2026-12-10" });
	c.note("Normal sooner", { due: "2026-12-05" });
	await c.sync();
	await c.sync(); // ordering uses the run's starting snapshot, so new tasks are ordered on the next sync
	const tasks = (await api.listTasks(A)).filter((t) => !t.deleted).sort((a, b) => (a.position ?? "").localeCompare(b.position ?? ""));
	assert.deepEqual(tasks.map((t) => t.title), ["High", "Normal sooner", "Normal later", "Low"]);
	await c.sync();
	assert.equal(c.last.events.length, 0, "ordering doesn't look like an edit");
}, { orderByPriority: true });

const sectionedBody = "intro\n\n## Shared\n\nshared text\n\n## Private\n\nsecret text\n";

test("Synced section heading: only that section goes to Google", async (c) => {
	c.note("Sectioned", {}, sectionedBody);
	await c.sync();
	const notes = (await gtask("Sectioned")).task.notes ?? "";
	assert.match(notes, /shared text/);
	assert.doesNotMatch(notes, /secret text|intro/);
	const g = await gtask("Sectioned");
	await api.patchTask(A, g.task.id, { notes: "shared from google" });
	await c.sync();
	const body = c.body("Sectioned");
	assert.match(body, /shared from google/);
	assert.match(body, /secret text/, "the rest of the note is kept");
	assert.match(body, /intro/, "the rest of the note is kept");
}, { sectionHeading: "Shared" });

test("Excluded headings stay out of Google and survive a pull", async (c) => {
	c.note("Excluded", {}, sectionedBody);
	await c.sync();
	const notes = (await gtask("Excluded")).task.notes ?? "";
	assert.match(notes, /shared text/);
	assert.doesNotMatch(notes, /secret text/);
	const g = await gtask("Excluded");
	await api.patchTask(A, g.task.id, { notes: "intro changed in google" });
	await c.sync();
	assert.match(c.body("Excluded"), /intro changed in google/);
	assert.match(c.body("Excluded"), /secret text/, "excluded section kept");
}, { excludeHeadings: "Private" });

// ---- Lists --------------------------------------------------------------------

async function deleteLists(title: string) {
	for (const l of (await api.listTaskLists()).filter((x) => x.title === title)) {
		await fetch(`https://tasks.googleapis.com/tasks/v1/users/@me/lists/${l.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${await accessToken()}` } });
	}
}

test("Automatic list creation: a context on a note gets a list named like the context, once", async (c) => {
	const context = `zz-it-auto-${stamp}`;
	try {
		c.note("Lands in auto list", { contexts: [context] });
		await c.sync();
		const made = (await api.listTaskLists()).find((l) => l.title === context);
		assert.ok(made, "the list exists in Google, named like the context");
		assert.equal(c.settings.listMappings.find((x) => x.listId === made!.id)?.context, context, "mapped and enabled");
		assert.ok((await api.listTasks(made!.id)).some((t) => t.title === "Lands in auto list"), "the task is in the new list");
		await c.sync();
		assert.equal((await api.listTaskLists()).filter((l) => l.title === context).length, 1, "no second list on the next run");
	} finally {
		await deleteLists(context);
	}
}, { createListsAutomatically: true });

test("Create a list with a title that differs from its context, and the note lands in it", async (c) => {
	const context = `zz-it-custom-${stamp}`;
	const title = `zz-tasknotes-it-C-${stamp}`;
	try {
		const engine = new SyncEngine(c.vault.app as unknown as App, api, c.settings);
		await engine.refreshLists();
		const made = await engine.createList({ context, title });
		assert.equal(made.listTitle, title);
		assert.equal(made.context, context, "mapped to the context, not to a list named like it");
		c.note("Lands in custom list", { contexts: [context] });
		await c.sync();
		assert.ok((await api.listTasks(made.listId)).some((t) => t.title === "Lands in custom list"), "the task is in the new list");
	} finally {
		await deleteLists(title);
	}
});

test("Automatic list creation is off by default: a context without a list creates nothing", async (c) => {
	const before = (await api.listTaskLists()).length;
	c.note("No list for me", { contexts: ["zzdefaultoff"] });
	await c.sync();
	assert.equal((await api.listTaskLists()).length, before);
});

// ---- Auth ---------------------------------------------------------------------
// These two call Google's token endpoint only. They don't touch any list.

test("Auth: a refresh token Google no longer accepts gives a clear SignInEndedError", async () => {
	const client = { clientId: creds.clientId, clientSecret: creds.clientSecret };
	const bogus = { accessToken: "", refreshToken: "1//0-not-a-real-refresh-token", expiresAt: 0, issuedAt: Date.now() - 8 * 86_400_000 };
	await assert.rejects(() => refresh(client, bogus), (e: unknown) => {
		assert.ok(e instanceof SignInEndedError, "the error type is SignInEndedError, not a raw HTTP error");
		assert.match((e as Error).message, /^Google ended your sign-in\. Sign in again/);
		assert.match((e as Error).message, /Testing mode/, "8 days after sign-in, the message names Testing mode");
		assert.doesNotMatch((e as Error).message, /invalid_grant|token endpoint/, "no raw Google error text");
		return true;
	});
});

test("Auth: a valid refresh gives a new access token and keeps the sign-in date", async () => {
	const client = { clientId: creds.clientId, clientSecret: creds.clientSecret };
	const issuedAt = Date.now() - 3 * 86_400_000;
	const fresh = await refresh(client, { accessToken: "", refreshToken: creds.tokens.refreshToken, expiresAt: 0, issuedAt });
	assert.ok(fresh.accessToken.length > 20);
	assert.ok(fresh.expiresAt > Date.now());
	assert.equal(fresh.issuedAt, issuedAt, "issuedAt carries over");
	assert.equal(fresh.refreshToken, creds.tokens.refreshToken);
});

// ---- Run ----------------------------------------------------------------------

const only = process.argv[3];
const results: { scenario: string; result: string }[] = [];
A = (await api.createTaskList(`zz-tasknotes-it-A-${stamp}`)).id;
B = (await api.createTaskList(`zz-tasknotes-it-B-${stamp}`)).id;
try {
	for (const [name, fn] of scenarios) {
		if (only && !name.toLowerCase().includes(only.toLowerCase())) continue;
		current = undefined;
		try {
			await clearLists();
			await fn();
			results.push({ scenario: name, result: "pass" });
		} catch (e) {
			results.push({ scenario: name, result: "FAIL" });
			console.log(`\n✗ ${name}\n  ${(e as Error).message.split("\n").join("\n  ")}`);
			const cur = current as Ctx | undefined; // set inside fn(); TS can't see that
			if (cur) console.log(`  engine log:\n    ${cur.logs.join("\n    ")}`);
		}
	}
} finally {
	for (const id of [A, B]) {
		const r = await fetch(`https://tasks.googleapis.com/tasks/v1/users/@me/lists/${id}`, { method: "DELETE", headers: { Authorization: `Bearer ${await accessToken()}` } });
		console.log(`cleanup: deleted test list, HTTP ${r.status}`);
	}
}
console.table(results);
const failed = results.filter((r) => r.result !== "pass").length;
console.log(`${results.length - failed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
