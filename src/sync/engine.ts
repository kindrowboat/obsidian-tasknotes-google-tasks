import type { App } from "obsidian";
import type { GoogleTask, TasksApi, TaskWrite } from "../google/tasksApi";
import type { ListMapping, NewList, PluginSettings } from "../settings";
import { slowWarnings } from "./timing";
import { CURSOR_MARGIN_MS, mergeDelta, needsFullCheck, toMap } from "./delta";
import { activeMappings, MAX_LISTS_PER_SYNC, mergeLists, pickListSlice, planListCreations } from "./lists";
export { activeMappings, mergeLists };
import { resolveConfig, TaskNotesConfig } from "../tasknotes/config";
import { LocalTask, TaskNoteRepository } from "../tasknotes/repository";
import {
	dateTargets,
	decodeGoogleNotes,
	dueFromGoogle,
	dueToGoogle,
	effectiveDate,
	encodeGoogleNotes,
	fingerprint,
	isCompleted,
	normaliseContext,
	parentAction,
	orderMoves,
	targetOrder,
	parseList,
	pickMappedContext,
	resolve,
	subtasksOf,
	statusFromGoogle,
	SyncFields,
	parentChange,
	wantedParent,
	wikilinkTo,
	taskLinks,
} from "./model";

export interface SyncSummary {
	pushed: number;
	pulled: number;
	createdLocal: number;
	createdRemote: number;
	deletedLocal: number;
	deletedRemote: number;
	/** Google tasks completed (not deleted) because their note was deleted. */
	completedRemote: number;
	errors: string[];
	/** One readable line per change this run made, for the sync log. */
	events: string[];
	/** The time each phase took, one line. */
	timing?: string;
}

/** Refuse to delete more than this share of linked tasks in one run (guards against an unindexed vault). */
const MAX_DELETE_FRACTION = 0.5;
const MAX_DELETE_FLOOR = 5;

interface RemoteEntry {
	task: GoogleTask;
	listId: string;
	context: string;
}

export class SyncEngine {
	private cfg!: TaskNotesConfig;
	private repo!: TaskNoteRepository;
	private summary!: SyncSummary;
	/** Google IDs linked during this run; absent from the remote snapshot, so cleanup must skip them. */
	private linkedThisRun = new Set<string>();
	/** Google IDs whose note was written from Google this run; their projects links as read at the start are stale. */
	private pulledThisRun = new Set<string>();
	/** Every task in the remote snapshot, to find a parent's subtasks. */
	private remoteTasks: GoogleTask[] = [];
	/** Google IDs deleted this run; stale in the remote snapshot, so ordering must skip them. */
	private deletedThisRun = new Set<string>();

	constructor(
		private app: App,
		private api: TasksApi,
		private settings: PluginSettings,
		private log: (msg: string) => void = () => {},
	) {}

	/** Vault paths the last run wrote to. */
	get touchedPaths(): ReadonlySet<string> {
		return this.repo?.touched ?? new Set();
	}

	/** Fetch lists from Google and store them in settings (does not save). */
	async refreshLists(): Promise<void> {
		const lists = await this.api.listTaskLists();
		this.settings.listMappings = mergeLists(this.settings.listMappings, lists);
	}

	/** Create one Google list and map it to its context. Does not save. */
	async createList(item: NewList): Promise<ListMapping> {
		const list = await this.api.createTaskList(item.title);
		const mapping: ListMapping = { listId: list.id, listTitle: list.title, context: item.context, enabled: true, present: true };
		this.settings.listMappings.push(mapping);
		const line = `Created Google list "${list.title}" for the context "${item.context}"`;
		this.summary?.events.push(line);
		this.log(line);
		return mapping;
	}

	/** Create a list for each context in `usedContexts` that has none, at most `limit`. Does not save. Call refreshLists() first. */
	async createLists(usedContexts: string[], limit: number): Promise<{ created: string[]; errors: string[] }> {
		const plan = planListCreations(usedContexts, this.settings.listMappings, limit);
		for (const n of plan.notes) this.log(n);
		const created: string[] = [];
		const errors: string[] = [];
		for (const item of plan.create) {
			try {
				created.push((await this.createList(item)).listTitle);
			} catch (e) {
				errors.push(`Could not create the list "${item.title}": ${e instanceof Error ? e.message : String(e)}`);
			}
		}
		return { created, errors };
	}

	async run(): Promise<SyncSummary> {
		const t0 = Date.now();
		this.linkedThisRun = new Set();
		this.pulledThisRun = new Set();
		this.summary = { pushed: 0, pulled: 0, createdLocal: 0, createdRemote: 0, deletedLocal: 0, deletedRemote: 0, completedRemote: 0, errors: [], events: [] };
		this.deletedThisRun = new Set();
		this.cfg = resolveConfig(this.app, this.settings);
		this.repo = new TaskNoteRepository(
			this.app,
			this.cfg,
			this.settings.idProperty,
			this.settings.listIdProperty,
			this.settings.linksProperty,
			parseList(this.settings.excludeHeadings),
			this.settings.sectionHeading,
		);

		await this.refreshLists();
		if (this.settings.createListsAutomatically) {
			const made = await this.createLists([...this.repo.usedContexts()], MAX_LISTS_PER_SYNC);
			this.summary.errors.push(...made.errors);
		}
		const active = activeMappings(this.settings.listMappings);
		if (active.length === 0) {
			this.log("No lists are mapped to contexts; nothing to sync.");
			return this.summary;
		}
		const contextToList = new Map(active.map((m) => [normaliseContext(m.context), m.listId]));
		// A sync can check only some of the lists, in turn. Moves and new notes still see every context.
		const { slice, next } = pickListSlice(active, this.settings.listCursor, this.settings.listsPerSync);
		this.settings.listCursor = next;
		if (slice.length < active.length) this.log(`Checking ${slice.length} of ${active.length} lists in this sync.`);
		const listToContext = new Map(slice.map((m) => [m.listId, normaliseContext(m.context)]));
		const mappedContexts = new Set(contextToList.keys());

		// Remote snapshot
		const remote = new Map<string, RemoteEntry>();
		for (const m of slice) {
			for (const t of await this.fetchList(m.listId)) {
				remote.set(t.id, { task: t, listId: m.listId, context: listToContext.get(m.listId)! });
			}
		}

		this.remoteTasks = [...remote.values()].map((e) => e.task);
		const t1 = Date.now();

		// Local snapshot, de-duplicating copied notes that carry the same Google ID.
		const locals = await this.repo.listTasks(this.settings.syncBody);
		const t2 = Date.now();
		const localById = new Map<string, LocalTask>();
		const unlinked: LocalTask[] = [];
		for (const t of locals) {
			if (t.googleTaskId && !localById.has(t.googleTaskId)) localById.set(t.googleTaskId, t);
			else {
				if (t.googleTaskId) {
					this.log(`${t.file.path} duplicates Google task ${t.googleTaskId}; treating it as a new task.`);
					t.googleTaskId = null;
				}
				unlinked.push(t);
			}
		}

		const records = this.settings.records;
		const ignored = new Set(this.settings.ignoredRemoteIds);
		const activeListIds = new Set(listToContext.keys());

		// Plan deletions first so the safety guard can veto them all at once.
		const localDeletes: LocalTask[] = [];
		const remoteDeletes: RemoteEntry[] = [];

		// 1. Linked local notes
		for (const [id, local] of localById) {
			const listId = local.listId ?? records[id]?.listId ?? null;
			if (listId && !activeListIds.has(listId)) continue; // list no longer synced; leave alone
			const r = remote.get(id);
			if (!r || r.task.deleted) {
				if (r?.task.deleted || records[id]) {
					localDeletes.push(local);
				} else {
					// Stale ID (unknown to us and not in Google): relink as a new task.
					local.googleTaskId = null;
					unlinked.push(local);
				}
				continue;
			}
			await this.guard(local.file.path, () => this.reconcile(local, r, contextToList, mappedContexts));
		}

		// 1b. Parent links both ways, once every linked task's list is settled.
		if (this.settings.subtaskLinkMode === "both") {
			const idByPath = new Map(Object.values(records).map((rec) => [rec.path, rec.googleTaskId]));
			for (const [id, local] of localById) {
				if (!records[id] || this.pulledThisRun.has(id)) continue;
				const task = this.remoteTasks.find((t) => t.id === id);
				if (!task || task.deleted) continue;
				await this.guard(local.file.path, () => this.syncParent(local, task, idByPath));
			}
		}

		// 2. Unlinked local notes with a mapped context → create in Google
		for (const local of unlinked) {
			const ctx = pickMappedContext(local.contexts, mappedContexts);
			if (!ctx) continue;
			if (!this.settings.includeCompletedOnLink && isCompleted(local.status, this.cfg)) continue;
			await this.guard(local.file.path, () => this.createRemote(local, ctx, contextToList.get(ctx)!));
		}

		// 3. Remote tasks without a local note. Top-level tasks first, so a subtask's parent already has a note to link to.
		const parentsFirst = [...remote].sort(([, x], [, y]) => Number(!!x.task.parent) - Number(!!y.task.parent));
		for (const [id, r] of parentsFirst) {
			if (localById.has(id) || r.task.deleted) continue;
			if (ignored.has(id)) continue;
			if (records[id]) {
				remoteDeletes.push(r);
				continue;
			}
			if (r.task.status === "completed" && !this.settings.includeCompletedOnLink) continue;
			if (!r.task.title?.trim()) continue; // Google keeps empty placeholder tasks around
			await this.guard(r.task.title, () => this.createLocal(r));
		}

		await this.applyDeletes(localDeletes, remoteDeletes);

		if (this.settings.orderByPriority) {
			for (const listId of activeListIds) await this.guard(`ordering list ${listId}`, () => this.orderList(listId, remote, localById));
		}

		// Forget records for tasks gone from both sides.
		for (const id of Object.keys(records)) {
			const rec = records[id];
			if (!activeListIds.has(rec.listId) || this.linkedThisRun.has(id)) continue;
			const r = remote.get(id);
			if ((!r || r.task.deleted) && !localById.has(id)) delete records[id];
		}

		// Drop questions that no longer apply: the task is gone, or its deleted note came back.
		const pending = this.settings.pendingSubtaskDecisions;
		for (const id of Object.keys(pending)) {
			const r = remote.get(id);
			if (!r || r.task.deleted || (pending[id].kind === "delete" && localById.has(id))) delete pending[id];
		}

		const times = { google: t1 - t0, scan: t2 - t1, total: Date.now() - t0 };
		this.summary.timing = `Google ${times.google} ms, scan ${times.scan} ms, total ${times.total} ms, ${locals.length} task note(s)`;
		this.log(`Timing: ${this.summary.timing}.`);
		for (const w of slowWarnings(times, locals.length)) console.warn(`[tasknotes-google-tasks] ${w}`);
		return this.summary;
	}

	/**
	 * Sort a list in Google: top-level tasks, and each parent's subtasks, by
	 * their note's priority weight, then date. Completed tasks are left where
	 * Google shows them; tasks with no note stay at the bottom. Only tasks out
	 * of place are moved. A move doesn't change a task's content or modified
	 * time, so it never looks like an edit to the next sync.
	 */
	private async orderList(listId: string, remote: Map<string, RemoteEntry>, localById: Map<string, LocalTask>) {
		const groups = new Map<string, GoogleTask[]>();
		for (const e of remote.values()) {
			const t = e.task;
			// A task moved to another list this run is stale here; it's ordered next sync.
			if (e.listId !== listId || t.deleted || t.hidden || t.status === "completed" || this.deletedThisRun.has(t.id)) continue;
			if (this.settings.records[t.id] && this.settings.records[t.id].listId !== listId) continue;
			const key = t.parent ?? "";
			groups.set(key, [...(groups.get(key) ?? []), t]);
		}
		for (const [parent, siblings] of groups) {
			siblings.sort((a, b) => (a.position ?? "").localeCompare(b.position ?? ""));
			const current = siblings.map((t) => t.id);
			const target = targetOrder(siblings.map((t) => {
				const local = localById.get(t.id);
				return {
					id: t.id,
					weight: local ? this.cfg.priorityWeights[local.priority] ?? this.cfg.priorityWeights[this.cfg.defaultPriority] ?? 0 : null,
					date: local ? effectiveDate(local.due, local.scheduled, this.settings.dateMapping) : null,
				};
			}));
			for (const m of orderMoves(current, target)) {
				await this.api.reorderTask(listId, m.id, m.previous, parent || undefined);
			}
		}
	}

	private recordLink(id: string, listId: string, path: string, fields: SyncFields) {
		// The tracked parent only means something while links sync both ways; otherwise drop it, so turning that on again starts from Google's nesting.
		const parent = this.settings.subtaskLinkMode === "both" ? this.settings.records[id]?.parent : undefined;
		this.settings.records[id] = { googleTaskId: id, listId, path, fingerprint: fingerprint(fields), ...(parent !== undefined ? { parent } : {}) };
	}

	/**
	 * Mirror a task's parent between its note's projects links and Google.
	 * The parent is the first projects link to a synced task in the same list
	 * that Google allows as a parent. A change on one side flows to the other;
	 * the first time a task is seen, Google's nesting is adopted.
	 */
	private async syncParent(local: LocalTask, task: GoogleTask, idByPath: Map<string, string>) {
		const records = this.settings.records;
		const rec = records[task.id];
		const remoteParent = task.parent ?? null;
		const hasSubtasks = subtasksOf(this.remoteTasks, task.id, false).length > 0;
		const candidates: string[] = [];
		for (const entry of local.projects) {
			const path = this.repo.resolveLink(entry, local.file.path);
			const pid = path ? idByPath.get(path) : undefined;
			if (!pid || pid === task.id) continue;
			const p = this.remoteTasks.find((t) => t.id === pid);
			const skip = !p || p.deleted ? "it isn't in Google"
				: hasSubtasks ? "this task has subtasks of its own, and Google allows one level"
				: records[pid]?.listId !== rec.listId ? "it's in another list"
				: p.parent ? "it's a subtask itself, and Google allows one level"
				: p.status === "completed" && pid !== remoteParent ? "it's completed"
				: null;
			if (skip) this.log(`${local.title}: not nesting under "${p?.title ?? pid}" in Google, because ${skip}.`);
			else candidates.push(pid);
		}
		const change = parentChange(wantedParent(candidates, remoteParent), remoteParent, rec.parent, this.settings.conflictPolicy);
		if (change !== undefined) {
			if (change) await this.api.setParent(rec.listId, task.id, change);
			else await this.api.moveToTopLevel(rec.listId, task.id);
			task.parent = change ?? undefined;
			rec.parent = change;
			this.log(change ? `→ ${local.title}: nested under "${this.remoteTasks.find((t) => t.id === change)?.title}"` : `→ ${local.title}: moved to the top level`);
			return;
		}
		const firstSight = rec.parent === undefined;
		const googleChanged = firstSight ? !!remoteParent && !candidates.includes(remoteParent) : remoteParent !== rec.parent;
		if (googleChanged) {
			// Mirror Google's nesting in the projects links: drop the old parent's link, add the new one's.
			const add = remoteParent && records[remoteParent] ? wikilinkTo(records[remoteParent].path) : null;
			const remove = !firstSight && rec.parent ? records[rec.parent]?.path ?? null : null;
			if (add || remove) await this.repo.replaceParentLink(local.file, add, remove);
			this.log(`← ${local.title}: parent link updated from Google`);
		}
		rec.parent = remoteParent;
	}

	private event(line: string) {
		this.summary.events.push(line);
		this.log(line);
	}

	/**
	 * Every task of one list, in the state Google has now. With "changed", a whole read happens when there is no cache or it is old.
	 * Otherwise only the changes (deleted tasks too) come from Google, and they replace the remembered copies.
	 * Any error in a change read falls back to a whole read.
	 */
	private async fetchList(listId: string): Promise<GoogleTask[]> {
		if (this.settings.fetchMode !== "changed") {
			if (Object.keys(this.settings.remoteCache).length) this.settings.remoteCache = {};
			return this.api.listTasks(listId);
		}
		const started = Date.now();
		const entry = this.settings.remoteCache[listId];
		if (entry && !needsFullCheck(entry, started, this.settings.fullCheckHours)) {
			try {
				const changed = await this.api.listTasks(listId, new Date(entry.cursor).toISOString());
				const tasks = mergeDelta(entry.tasks, changed);
				this.settings.remoteCache[listId] = { ...entry, tasks, cursor: started - CURSOR_MARGIN_MS };
				this.log(`Read ${changed.length} changed task(s) of a list, not the whole list.`);
				return Object.values(tasks);
			} catch (e) {
				this.log(`Reading only the changes failed (${e instanceof Error ? e.message : String(e)}). Reading the whole list.`);
			}
		}
		const tasks = await this.api.listTasks(listId);
		this.settings.remoteCache[listId] = { tasks: toMap(tasks), cursor: started - CURSOR_MARGIN_MS, fullAt: started };
		return tasks;
	}

	private async guard(label: string, fn: () => Promise<void>) {
		try {
			await fn();
		} catch (e) {
			const msg = `${label}: ${e instanceof Error ? e.message : String(e)}`;
			this.summary.errors.push(msg);
			this.log(msg);
		}
	}

	private localFields(local: LocalTask, context: string): SyncFields {
		return {
			title: local.title,
			status: local.status,
			date: effectiveDate(local.due, local.scheduled, this.settings.dateMapping),
			notes: this.settings.syncBody ? local.notes : "",
			context,
		};
	}

	private remoteFields(r: RemoteEntry): SyncFields {
		const { notes, status } = decodeGoogleNotes(r.task.notes);
		return {
			title: r.task.title ?? "",
			status: statusFromGoogle(r.task.status, status, this.cfg),
			date: dueFromGoogle(r.task.due),
			notes: this.settings.syncBody ? notes : "",
			context: r.context,
		};
	}

	private toGoogle(f: SyncFields): TaskWrite {
		const done = isCompleted(f.status, this.cfg);
		const w: TaskWrite = {
			title: f.title,
			status: done ? "completed" : "needsAction",
			due: dueToGoogle(f.date),
			completed: done ? undefined : null,
			// local.notes already went through repo's own section/exclude selection; stripping again here
			// is a harmless no-op for exclude mode, and skipped for section mode so it can't double-extract.
			notes: encodeGoogleNotes(f, this.cfg, this.settings.sectionHeading ? [] : parseList(this.settings.excludeHeadings)),
		};
		return w;
	}

	private async reconcile(
		local: LocalTask,
		r: RemoteEntry,
		contextToList: Map<string, string>,
		mappedContexts: Set<string>,
	) {
		const id = r.task.id;
		// A note with no mapped context stays in its current list.
		const localCtx = pickMappedContext(local.contexts, mappedContexts) ?? r.context;
		let lf = this.localFields(local, localCtx);
		const rf = this.remoteFields(r);
		const rec = this.settings.records[id];
		const pending = this.settings.pendingSubtaskDecisions;

		// Completing a parent on Google also completes its open subtasks, and Google won't reopen them.
		const completing = isCompleted(lf.status, this.cfg) && r.task.status !== "completed";
		const openSubtasks = completing ? subtasksOf(this.remoteTasks, id, true) : [];
		const completeAction = openSubtasks.length
			? parentAction(this.settings.parentCompleteAction, pending, id, "complete", lf.title)
			: null;
		if (!completeAction && pending[id]?.kind === "complete") delete pending[id];
		// Held: compare and push as if the note were still open, so only the completion waits.
		const held = completeAction === "hold";
		if (held) lf = { ...lf, status: rf.status };

		const decision = resolve(lf, rf, rec?.fingerprint, local.modified, Date.parse(r.task.updated) || 0, this.settings.conflictPolicy);

		if (decision.kind === "push") {
			let listId = r.listId;
			let taskId = id;
			const write = this.toGoogle(lf);
			if (!this.settings.syncBody) write.notes = this.mergeMarkerOnly(r, lf);
			if (completeAction === "unnest") await this.unnest(r.listId, openSubtasks, lf.title);
			if (lf.context !== r.context) {
				if (this.settings.parentMoveAction === "unnest") {
					await this.unnest(r.listId, subtasksOf(this.remoteTasks, id, false), lf.title);
				}
				const target = contextToList.get(lf.context)!;
				const { task: moved, recreated } = await this.api.moveTask(r.listId, id, target, write);
				listId = target;
				taskId = moved.id;
				if (recreated) {
					this.log(
						`${lf.title}: Google refused to move this task directly (for example, a recurring task), so it was recreated in the new list under a new ID. Gmail links did not carry over.`,
					);
				}
			}
			await this.api.patchTask(listId, taskId, write);
			if (taskId !== id) {
				delete this.settings.records[id];
				this.linkedThisRun.add(taskId);
			}
			await this.repo.link(local.file, taskId, listId);
			this.recordLink(taskId, listId, local.file.path, lf);
			if (completeAction && !held) delete pending[id];
			this.summary.pushed++;
			this.event(held ? `Updated in Google, completion held back for open subtasks: ${lf.title}` : lf.context !== r.context ? `Updated in Google and moved to @${lf.context}: ${lf.title}` : `Updated in Google: ${lf.title}`);
		} else if (decision.kind === "pull") {
			const dateTarget = dateTargets(this.settings.dateMapping, !!local.due, !!local.scheduled, rf.date);
			const previousContext = pickMappedContext(local.contexts, mappedContexts);
			// While held, Google still shows the task open; don't reopen the note.
			const status = held ? local.status : rf.status;
			const file = await this.repo.update(local, { ...rf, status, googleTaskId: id, listId: r.listId, completedAt: r.task.completed, dateTarget, previousContext, parentLink: this.parentLink(r.task.parent), sourceLinks: taskLinks(r.task.links) }, this.settings.syncBody);
			this.recordLink(id, r.listId, file.path, rf);
			this.pulledThisRun.add(id);
			this.summary.pulled++;
			this.event(`Updated in Obsidian: ${rf.title}`);
		} else {
			if (local.listId !== r.listId) await this.repo.link(local.file, id, r.listId);
			this.recordLink(id, r.listId, local.file.path, lf);
		}
	}

	/** Move subtasks to the top level of their list, so a change to their parent doesn't carry over to them. */
	private async unnest(listId: string, subtaskIds: string[], parentTitle: string) {
		for (const sid of subtaskIds) {
			await this.api.moveToTopLevel(listId, sid);
			const t = this.remoteTasks.find((x) => x.id === sid);
			if (t) t.parent = undefined;
			this.log(`  ↳ moved subtask "${t?.title ?? sid}" of "${parentTitle}" to the top level`);
		}
	}

	/** Wikilink to a Google parent task's note, if that parent is linked locally and the setting is on. */
	private parentLink(parentId: string | undefined): string | null {
		if (this.settings.subtaskLinkMode === "off") return null;
		const path = parentId ? this.settings.records[parentId]?.path : undefined;
		return path ? wikilinkTo(path) : null;
	}

	/** When the body isn't synced, keep Google's free text and only rewrite the status marker. */
	private mergeMarkerOnly(r: RemoteEntry, lf: SyncFields): string {
		const { notes } = decodeGoogleNotes(r.task.notes);
		return encodeGoogleNotes({ ...lf, notes }, this.cfg);
	}

	private async createRemote(local: LocalTask, ctx: string, listId: string) {
		const lf = this.localFields(local, ctx);
		const created = await this.api.insertTask(listId, this.toGoogle(lf));
		await this.repo.link(local.file, created.id, listId);
		this.recordLink(created.id, listId, local.file.path, lf);
		this.linkedThisRun.add(created.id);
		this.summary.createdRemote++;
		this.event(`Created in Google: ${lf.title}`);
	}

	private async createLocal(r: RemoteEntry) {
		const rf = this.remoteFields(r);
		const dateTarget = dateTargets(this.settings.dateMapping, false, false, rf.date);
		const file = await this.repo.create({ ...rf, googleTaskId: r.task.id, listId: r.listId, completedAt: r.task.completed, dateTarget, previousContext: null, parentLink: this.parentLink(r.task.parent), sourceLinks: taskLinks(r.task.links) }, this.settings.syncBody);
		this.recordLink(r.task.id, r.listId, file.path, rf);
		this.summary.createdLocal++;
		this.event(`Created in Obsidian: ${file.path}`);
	}

	private async applyDeletes(localDeletes: LocalTask[], remoteDeletes: RemoteEntry[]) {
		const total = localDeletes.length + remoteDeletes.length;
		if (total === 0) return;
		const linked = Object.keys(this.settings.records).length;
		if (total > MAX_DELETE_FLOOR && total > linked * MAX_DELETE_FRACTION) {
			const msg = `Refusing to delete ${total} of ${linked} linked tasks in one sync. If this is intended, use "Reset sync state" and sync again.`;
			this.summary.errors.push(msg);
			this.log(msg);
			return;
		}
		for (const local of localDeletes) {
			const id = local.googleTaskId!;
			await this.guard(local.file.path, async () => {
				if (this.settings.propagateDeletions) {
					await this.repo.trash(local.file);
					this.summary.deletedLocal++;
					this.event(`Deleted in Google, moved to Obsidian's trash: ${local.file.path}`);
				} else {
					await this.repo.unlink(local.file);
					this.event(`Deleted in Google, unlinked: ${local.file.path}`);
				}
				delete this.settings.records[id];
			});
		}
		for (const r of remoteDeletes) {
			await this.guard(r.task.title ?? r.task.id, async () => {
				const completing = this.settings.remoteDeleteAction === "complete";
				if (this.settings.propagateDeletions) {
					// Google cascades to subtasks: deleting a parent deletes them all, completing it completes the open ones.
					const subtasks = subtasksOf(this.remoteTasks, r.task.id, completing);
					if (subtasks.length) {
						const title = r.task.title ?? r.task.id;
						const kind = completing ? "complete" : "delete";
						const setting = completing ? this.settings.parentCompleteAction : this.settings.parentDeleteAction;
						const action = parentAction(setting, this.settings.pendingSubtaskDecisions, r.task.id, kind, title);
						if (action === "hold") {
							this.log(`${title}: not ${completing ? "completed" : "deleted"} in Google yet, waiting for its subtasks.`);
							return; // keeps the record, so it's retried next sync
						}
						if (action === "unnest") await this.unnest(r.listId, subtasks, title);
						delete this.settings.pendingSubtaskDecisions[r.task.id];
					}
				}
				if (this.settings.propagateDeletions && completing) {
					if (r.task.status !== "completed") await this.api.patchTask(r.listId, r.task.id, { status: "completed" });
					this.settings.ignoredRemoteIds.push(r.task.id); // so it isn't re-imported as a completed task
					this.summary.completedRemote++;
					this.event(`Deleted in Obsidian, completed in Google: ${r.task.title}`);
				} else if (this.settings.propagateDeletions) {
					await this.api.deleteTask(r.listId, r.task.id);
					this.deletedThisRun.add(r.task.id);
					this.summary.deletedRemote++;
					this.event(`Deleted in Obsidian, deleted in Google: ${r.task.title}`);
				} else {
					this.settings.ignoredRemoteIds.push(r.task.id);
					this.event(`Deleted in Obsidian, unlinked in Google: ${r.task.title}`);
				}
				delete this.settings.records[r.task.id];
			});
		}
	}
}
