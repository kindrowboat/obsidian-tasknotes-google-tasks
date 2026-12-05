import type { GoogleTask } from "../google/tasksApi";

/** What the plugin remembers of one list between syncs, so a sync can ask Google for changes only. */
export interface ListCache {
	tasks: Record<string, GoogleTask>;
	/** Ask Google for tasks changed since this time (ms). It is earlier than the read, to absorb clock differences. */
	cursor: number;
	/** When the whole list was last read (ms). */
	fullAt: number;
}

export type RemoteCache = Record<string, ListCache>;

/** How far before a read the cursor is set. Reading a change twice is harmless. */
export const CURSOR_MARGIN_MS = 5 * 60_000;

/** A whole read is due when there is no cache, or the last whole read is older than `hours`. 0 hours means always. */
export function needsFullCheck(entry: ListCache | undefined, now: number, hours: number): boolean {
	if (!entry || !(hours > 0)) return true;
	return now - entry.fullAt >= hours * 3_600_000 || now < entry.fullAt;
}

/** The list as it is now: the remembered tasks, with each changed task (a deleted one too) replacing its old copy. */
export function mergeDelta(tasks: Record<string, GoogleTask>, changed: GoogleTask[]): Record<string, GoogleTask> {
	const out = { ...tasks };
	for (const t of changed) out[t.id] = t;
	return out;
}

export function toMap(tasks: GoogleTask[]): Record<string, GoogleTask> {
	return Object.fromEntries(tasks.map((t) => [t.id, t]));
}
