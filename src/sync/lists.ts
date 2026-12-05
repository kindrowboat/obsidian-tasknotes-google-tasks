import type { GoogleTaskList } from "../google/tasksApi";
import type { ListMapping, NewList } from "../settings";
import { normaliseContext } from "./model";

/**
 * Merge the Google Tasks lists returned by the API into the stored mappings.
 * New lists are added disabled with no context; missing lists are flagged.
 */
export function mergeLists(existing: ListMapping[], lists: GoogleTaskList[]): ListMapping[] {
	const byId = new Map(existing.map((m) => [m.listId, m]));
	const seen = new Set<string>();
	const out: ListMapping[] = [];
	for (const l of lists) {
		seen.add(l.id);
		const prev = byId.get(l.id);
		out.push(prev
			? { ...prev, listTitle: l.title, present: true }
			: { listId: l.id, listTitle: l.title, context: "", enabled: false, present: true });
	}
	for (const m of existing) if (!seen.has(m.listId)) out.push({ ...m, present: false });
	return out;
}

/** Active mappings: enabled, present, with a context. Throws if two lists share a context. */
export function activeMappings(mappings: ListMapping[]): ListMapping[] {
	const active = mappings.filter((m) => m.enabled && m.present && m.context.trim());
	const seen = new Map<string, string>();
	for (const m of active) {
		const ctx = normaliseContext(m.context);
		const other = seen.get(ctx);
		if (other) throw new Error(`Context "${ctx}" is mapped to both "${other}" and "${m.listTitle}". Each context must map to one list.`);
		seen.set(ctx, m.listTitle);
	}
	return active;
}

/**
 * The lists one sync checks. `perSync` of 0, or at least as many as there are lists, means all of them.
 * Otherwise it takes `perSync` lists in turn, starting at `cursor`, so every list gets its turn.
 */
export function pickListSlice<T extends { listId: string }>(active: T[], cursor: number, perSync: number): { slice: T[]; next: number } {
	const sorted = [...active].sort((a, b) => (a.listId < b.listId ? -1 : a.listId > b.listId ? 1 : 0));
	const k = Math.floor(Number(perSync)) || 0;
	if (k <= 0 || k >= sorted.length) return { slice: sorted, next: 0 };
	const start = ((Math.floor(Number(cursor)) || 0) % sorted.length + sorted.length) % sorted.length;
	const slice = Array.from({ length: k }, (_, i) => sorted[(start + i) % sorted.length]);
	return { slice, next: (start + k) % sorted.length };
}

/** A sync creates at most this many lists on its own. A typo in a context then cannot create a flood of lists. */
export const MAX_LISTS_PER_SYNC = 3;

export interface ListPlan {
	/** Lists to create now, one per context, named like the context. */
	create: NewList[];
	/** Why a context got no list, for the log. */
	notes: string[];
}

const key = (s: string) => s.trim().toLowerCase();

/**
 * Decide which Google lists a sync creates: one per context on a note that no list maps to, named like the context.
 * A context whose name already matches a Google list gets none, because that would duplicate the list. The user
 * maps the existing list instead. At most `limit` lists are created.
 */
export function planListCreations(usedContexts: string[], mappings: ListMapping[], limit: number): ListPlan {
	const mapped = new Set(mappings.filter((m) => m.enabled && m.present && m.context.trim()).map((m) => normaliseContext(m.context)));
	const titles = new Set(mappings.filter((m) => m.present).map((m) => key(m.listTitle)));
	const notes: string[] = [];
	const candidates: NewList[] = [];
	for (const ctx of [...new Set(usedContexts.map(normaliseContext))].filter(Boolean).sort()) {
		if (mapped.has(ctx)) continue;
		if (titles.has(key(ctx))) notes.push(`A Google list titled "${ctx}" already exists, so none was created for the context "${ctx}". Map that list to it in the settings.`);
		else candidates.push({ context: ctx, title: ctx });
	}
	if (candidates.length > limit) notes.push(`${candidates.length - limit} more list(s) wait for the next run (limit ${limit}).`);
	return { create: candidates.slice(0, limit), notes };
}

/** What the automation functions and the settings screen return: whether it worked, and a sentence that says why. */
export interface ListResult {
	ok: boolean;
	message: string;
}

const same = (a: string, b: string) => key(a) === key(b);

/** Check a new list before creating it. Refuses a context that already maps to a list, and a title Google already has. */
export function checkNewList(mappings: ListMapping[], context: string, title = ""): ListResult & { list?: NewList } {
	const ctx = normaliseContext(context);
	if (!ctx) return { ok: false, message: "Give the context a name." };
	const mappedTo = mappings.find((m) => m.enabled && m.present && normaliseContext(m.context) === ctx);
	if (mappedTo) return { ok: false, message: `The context "${ctx}" already maps to the list "${mappedTo.listTitle}".` };
	const name = title.trim() || ctx;
	if (mappings.some((m) => m.present && same(m.listTitle, name))) return { ok: false, message: `A Google list titled "${name}" already exists. Map it to the context instead.` };
	return { ok: true, message: `The Google list "${name}" will map to the context "${ctx}".`, list: { context: ctx, title: name } };
}

/** A list is found by `id`, or by `title` (any case). Give `context`, `enabled`, or both. */
export interface MapChange {
	id?: string;
	title?: string;
	context?: string;
	enabled?: boolean;
}

/** Change the context or the sync switch of a list that exists. Refuses what the settings screen shows as a problem. */
export function changeMapping(mappings: ListMapping[], change: MapChange): ListResult & { mappings: ListMapping[]; list?: ListMapping } {
	const fail = (message: string) => ({ ok: false, message, mappings });
	if (change.context === undefined && change.enabled === undefined) return fail("Give a context, enabled, or both.");
	let found: ListMapping[];
	if (change.id) found = mappings.filter((m) => m.listId === change.id);
	else if (change.title) found = mappings.filter((m) => same(m.listTitle, change.title!));
	else return fail("Give the list's id or title.");
	if (found.length === 0) return fail(`No list matches "${change.id ?? change.title}". Refresh the lists first.`);
	if (found.length > 1) return fail(`Several lists are titled "${change.title}". Use the id.`);
	const list = found[0];
	const context = change.context === undefined ? list.context : normaliseContext(change.context);
	const enabled = change.enabled ?? list.enabled;
	if (enabled && !context) return fail(`The list "${list.listTitle}" needs a context to sync.`);
	if (enabled && !list.present) return fail(`The list "${list.listTitle}" no longer exists in Google Tasks.`);
	const clash = enabled && mappings.find((m) => m !== list && m.enabled && m.present && normaliseContext(m.context) === context);
	if (clash) return fail(`The context "${context}" is already used by the list "${clash.listTitle}".`);
	const updated = { ...list, context, enabled };
	return { ok: true, message: `The list "${list.listTitle}" ${enabled ? `syncs with the context "${context}"` : "does not sync"}.`, mappings: mappings.map((m) => (m === list ? updated : m)), list: updated };
}
