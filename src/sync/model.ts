/**
 * Pure sync model: no Obsidian or network imports, so it can be unit tested.
 *
 * Both sides are normalised into a `SyncFields` shape. Change detection is done
 * by comparing fingerprints of those fields against the fingerprint recorded at
 * the last successful sync.
 */

/** Fields that are kept in sync between a task note and a Google task. */
export interface SyncFields {
	title: string;
	/** TaskNotes status value, e.g. "open", "in-progress", "done". */
	status: string;
	/** The date Google stores (its "scheduled" date), as YYYY-MM-DD, or null. */
	date: string | null;
	/** Free-text description (note body / Google task notes), without the metadata line. */
	notes: string;
	/** The context this task belongs to (determines the Google list). */
	context: string;
}

/** What we remember about a linked pair after a successful sync. */
export interface SyncRecord {
	googleTaskId: string;
	listId: string;
	/** Vault path at last sync; informational only (identity lives in frontmatter). */
	path: string;
	/** Fingerprint of the fields as they were after the last sync. */
	fingerprint: string;
	/**
	 * Google parent task ID after the last sync, or null for top level; only
	 * tracked with subtask links "Both ways". Kept out of the fingerprint, so a
	 * parent change never counts as an edit to the task's fields.
	 */
	parent?: string | null;
}

export type Side = "local" | "remote";

export type Resolution =
	| { kind: "none" }
	| { kind: "push" }
	| { kind: "pull" };

/** Prefix of the metadata line appended to Google task notes. */
export const META_PREFIX = "[tasknotes:";

/** Google Tasks limits notes to 8192 characters. */
export const GOOGLE_NOTES_LIMIT = 8192;

export function fingerprint(f: SyncFields): string {
	// Stable, order-fixed serialisation. Not cryptographic; it only needs to change when a field changes.
	const s = JSON.stringify([f.title.trim(), f.status, f.date ?? "", normaliseNotes(f.notes), f.context]);
	let h1 = 0xdeadbeef ^ s.length;
	let h2 = 0x41c6ce57 ^ s.length;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

/** Every link Google attached to a task (e.g. the Gmail message it was created from). A task can have more than one. Read-only on Google's side. */
export function taskLinks(links: { description?: string; link?: string; type?: string }[] | undefined): string[] {
	return (links ?? []).map((l) => l.link).filter((l): l is string => !!l);
}

export function normaliseNotes(notes: string): string {
	return notes.replace(/\r\n/g, "\n").trim();
}

/**
 * Decide which way a linked pair should flow.
 *
 * - neither side changed since last sync → nothing
 * - only one side changed → copy that side over the other
 * - both changed → decided by `policy`: the newer modification time, or always one side
 */
export type ConflictPolicy = "newest" | "obsidian" | "google";

export function resolve(
	local: SyncFields,
	remote: SyncFields,
	lastFingerprint: string | undefined,
	localModified: number,
	remoteModified: number,
	policy: ConflictPolicy = "newest",
): Resolution {
	const lf = fingerprint(local);
	const rf = fingerprint(remote);
	if (lf === rf) return { kind: "none" };
	const localChanged = lf !== lastFingerprint;
	const remoteChanged = rf !== lastFingerprint;
	if (localChanged && !remoteChanged) return { kind: "push" };
	if (remoteChanged && !localChanged) return { kind: "pull" };
	if (policy === "obsidian") return { kind: "push" };
	if (policy === "google") return { kind: "pull" };
	return localModified >= remoteModified ? { kind: "push" } : { kind: "pull" };
}

// ---- Subtasks --------------------------------------------------------------

/**
 * What happens to a parent's subtasks when the parent is completed or deleted
 * from Obsidian. "google" is what Google itself does: it completes or deletes
 * them too. "unnest" moves them to the top level first, "hold" keeps the
 * parent's change off Google until its subtasks are done, and "ask" holds the
 * change until the user picks one of the others.
 */
export type ParentAction = "google" | "unnest" | "hold" | "ask";
export type DecidedParentAction = Exclude<ParentAction, "ask">;

export interface PendingSubtaskDecision {
	kind: "complete" | "delete";
	title: string;
	/** The user's pick; applied at the next sync. */
	answer?: DecidedParentAction;
	/** The "Ask" window was already shown once for this one. */
	asked?: boolean;
}

/** Direct subtasks of `parentId` that Google still has; `openOnly` skips completed ones. */
export function subtasksOf(
	tasks: Iterable<{ id: string; parent?: string; status: string; deleted?: boolean }>,
	parentId: string,
	openOnly: boolean,
): string[] {
	const out: string[] = [];
	for (const t of tasks) {
		if (t.parent === parentId && !t.deleted && !(openOnly && t.status === "completed")) out.push(t.id);
	}
	return out;
}

/**
 * The action for one parent: the user's answer to an earlier "Ask" if there is
 * one, otherwise the setting. "ask" records a pending decision in `pending` and
 * returns "hold" until it's answered.
 */
export function parentAction(
	setting: ParentAction,
	pending: Record<string, PendingSubtaskDecision>,
	id: string,
	kind: PendingSubtaskDecision["kind"],
	title: string,
): DecidedParentAction {
	const p = pending[id];
	if (p?.kind === kind && p.answer) return p.answer;
	if (setting !== "ask") return setting;
	if (p?.kind !== kind) pending[id] = { kind, title };
	return "hold";
}

// ---- Sync log ---------------------------------------------------------------

export interface SyncLogEntry {
	time: number;
	events: string[];
	errors: string[];
	/** How long the phases took, for a bug report. Only on runs that are logged. */
	timing?: string;
}

export const SYNC_LOG_LIMIT = 50;

/** Adds a run that changed something or had errors. A no-op run, or the same errors again, adds nothing, so it writes nothing. */
export function appendToLog(log: SyncLogEntry[], run: { events: string[]; errors: string[]; timing?: string }, time: number): SyncLogEntry[] {
	if (!run.events.length && !run.errors.length) return log;
	if (!run.events.length && JSON.stringify(run.errors) === JSON.stringify(log[0]?.errors)) return log;
	return [{ time, events: run.events, errors: run.errors, ...(run.timing ? { timing: run.timing } : {}) }, ...log].slice(0, SYNC_LOG_LIMIT);
}

// ---- Status <-> Google -----------------------------------------------------

export interface StatusConfig {
	/** Status used for incomplete tasks coming from Google with no marker. */
	defaultOpenStatus: string;
	/** Status written when a Google task is completed. */
	doneStatus: string;
	/** All TaskNotes statuses that count as completed. */
	completedStatuses: string[];
}

export function isCompleted(status: string, cfg: StatusConfig): boolean {
	return cfg.completedStatuses.includes(status);
}

/** Thrown by `encodeGoogleNotes` instead of truncating when the note is still too long after stripping excluded headings. */
export class NotesTooLongError extends Error {
	constructor(title: string, length: number, limit: number) {
		super(`"${title}": note body is ${length} characters, over Google's ${limit}-character limit. Shorten it, or exclude a heading section in settings, then sync again.`);
	}
}

/** Parse a comma-separated setting (e.g. excluded headings) into trimmed, non-empty entries. */
export function parseList(csv: string): string[] {
	return csv.split(",").map((s) => s.trim()).filter(Boolean);
}

/**
 * Remove whole sections headed by one of `headings` (matched case-insensitively
 * against the heading text) from Markdown `body`. A removed section runs from
 * its heading line to the next heading of the same or shallower level, or the
 * end of the text. For notes bulked up by a heading a daily-note/planner
 * plugin adds (e.g. "## Plan", "## Daybook") that has nothing to do with the task.
 */
export function stripHeadingSections(body: string, headings: string[]): string {
	const wanted = new Set(headings.map((h) => h.toLowerCase()));
	if (!wanted.size) return body;
	const out: string[] = [];
	let skipLevel: number | null = null;
	for (const line of body.split("\n")) {
		const m = /^(#{1,6})\s+(.*)$/.exec(line);
		if (m) {
			const level = m[1].length;
			if (skipLevel !== null && level <= skipLevel) skipLevel = null;
			if (skipLevel === null && wanted.has(m[2].trim().toLowerCase())) {
				skipLevel = level;
				continue;
			}
		}
		if (skipLevel !== null) continue;
		out.push(line);
	}
	return out.join("\n").trim();
}

/** Line index and heading level of the first heading in `lines` matching `title` (case-insensitive), or null. */
function findHeading(lines: string[], title: string): { line: number; level: number } | null {
	const want = title.trim().toLowerCase();
	for (let i = 0; i < lines.length; i++) {
		const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]);
		if (m && m[2].trim().toLowerCase() === want) return { line: i, level: m[1].length };
	}
	return null;
}

/** End line (exclusive) of a section: the next heading of the same or shallower level, or the end of `lines`. */
function sectionEnd(lines: string[], headingLine: number, level: number): number {
	for (let i = headingLine + 1; i < lines.length; i++) {
		const m = /^(#{1,6})\s+/.exec(lines[i]);
		if (m && m[1].length <= level) return i;
	}
	return lines.length;
}

/**
 * Content of the first section headed `heading` in `body` (first match only,
 * like Helm's own "## Plan"/"## Daybook" lookup), or "" if that heading isn't
 * present yet. `heading` may be any level; an empty `heading` means "no
 * section configured", so the whole body is returned.
 */
export function extractSection(body: string, heading: string): string {
	if (!heading.trim()) return body;
	const lines = body.split("\n");
	const h = findHeading(lines, heading);
	return h ? lines.slice(h.line + 1, sectionEnd(lines, h.line, h.level)).join("\n").trim() : "";
}

/**
 * `body` with the first section headed `heading` replaced by `content` (the
 * heading is added, as a level-2 heading, if the note doesn't have it yet).
 * Everything else in `body` is left exactly as it was.
 */
export function replaceSection(body: string, heading: string, content: string): string {
	if (!heading.trim()) return content;
	const lines = body.split("\n");
	const h = findHeading(lines, heading);
	if (!h) {
		const block = [`## ${heading.trim()}`, ...(content ? [content] : [])];
		return (body.trim() ? [body.trim(), "", ...block] : block).join("\n").trim();
	}
	const end = sectionEnd(lines, h.line, h.level);
	return [...lines.slice(0, h.line + 1), ...(content ? [content] : []), ...lines.slice(end)].join("\n").trim();
}

/**
 * `body` with every section headed by one of `headings` kept exactly as it
 * was, and everything else collapsed into one `newSynced` block where the
 * non-excluded content used to be. Used to pull in Google's notes without
 * wiping out an excluded section (e.g. a planner plugin's "## Daybook").
 */
export function mergeExcluded(body: string, headings: string[], newSynced: string): string {
	const wanted = new Set(headings.map((h) => h.toLowerCase()));
	if (!wanted.size) return newSynced;
	const out: string[] = [];
	let skipLevel: number | null = null;
	let inserted = false;
	for (const line of body.split("\n")) {
		const m = /^(#{1,6})\s+(.*)$/.exec(line);
		if (m) {
			const level = m[1].length;
			if (skipLevel !== null && level <= skipLevel) skipLevel = null;
			if (skipLevel === null && wanted.has(m[2].trim().toLowerCase())) {
				skipLevel = level;
				out.push(line);
				continue;
			}
		}
		if (skipLevel !== null) {
			out.push(line);
			continue;
		}
		if (!inserted) {
			inserted = true;
			if (newSynced) out.push(newSynced);
		}
	}
	if (!inserted && newSynced) out.push(newSynced);
	return out.join("\n").trim();
}

/**
 * Build the Google notes field: the free-text notes (after stripping any
 * excluded heading sections), then (for non-default statuses that Google
 * can't represent) a metadata line on its own.
 *
 *   Buy oat milk
 *
 *   [tasknotes: status=in-progress]
 *
 * Throws `NotesTooLongError` instead of truncating if the result is still
 * over Google's limit, so the caller can refuse to push rather than
 * silently cut the note off mid-content.
 */
export function encodeGoogleNotes(fields: SyncFields, cfg: StatusConfig, excludeHeadings: string[] = []): string {
	const notes = normaliseNotes(stripHeadingSections(normaliseNotes(fields.notes), excludeHeadings));
	const needsMarker = !isCompleted(fields.status, cfg) && fields.status !== cfg.defaultOpenStatus;
	const meta = needsMarker ? `${META_PREFIX} status=${fields.status}]` : "";
	const room = GOOGLE_NOTES_LIMIT - (meta ? meta.length + 2 : 0);
	if (notes.length > room) throw new NotesTooLongError(fields.title, notes.length, room);
	if (!meta) return notes;
	return notes ? `${notes}\n\n${meta}` : meta;
}

/** Split Google notes into free text and the status recorded in the metadata line (if any). */
export function decodeGoogleNotes(raw: string | undefined): { notes: string; status: string | null } {
	const text = (raw ?? "").replace(/\r\n/g, "\n");
	const lines = text.split("\n");
	let status: string | null = null;
	const kept: string[] = [];
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith(META_PREFIX) && trimmed.endsWith("]")) {
			const m = /status=([^\s\]]+)/.exec(trimmed);
			if (m) status = m[1];
			continue;
		}
		kept.push(line);
	}
	return { notes: kept.join("\n").trim(), status };
}

/** TaskNotes status for a Google task. */
export function statusFromGoogle(
	googleStatus: "needsAction" | "completed",
	markerStatus: string | null,
	cfg: StatusConfig,
): string {
	if (googleStatus === "completed") {
		// Keep a specific completed status if the marker names one; otherwise the default.
		return markerStatus && isCompleted(markerStatus, cfg) ? markerStatus : cfg.doneStatus;
	}
	if (markerStatus && !isCompleted(markerStatus, cfg)) return markerStatus;
	return cfg.defaultOpenStatus;
}

// ---- Dates -----------------------------------------------------------------

/**
 * Which TaskNotes date Google's single date maps to. Google's API only exposes
 * one date (shown as the task's date in Google Tasks; not its deadline).
 *
 * - "due-or-scheduled": the note's due date if it has one, otherwise its scheduled date
 * - "due" / "scheduled": always that property
 */
export type DateMapping = "due-or-scheduled" | "due" | "scheduled";
export type DateProperty = "due" | "scheduled";

/** The date a note sends to Google. */
export function effectiveDate(due: string | null, scheduled: string | null, mode: DateMapping): string | null {
	if (mode === "due") return due;
	if (mode === "scheduled") return scheduled;
	return due ?? scheduled;
}

/**
 * Which note properties to write when a date comes in from Google.
 * In fallback mode the date goes back to whichever property it came from
 * (due for new notes), and clearing it clears both so neither resurfaces.
 */
export function dateTargets(
	mode: DateMapping,
	hasDue: boolean,
	hasScheduled: boolean,
	date: string | null,
): { set: DateProperty | null; clear: DateProperty[] } {
	if (mode !== "due-or-scheduled") return date ? { set: mode, clear: [] } : { set: null, clear: [mode] };
	if (!date) return { set: null, clear: ["due", "scheduled"] };
	return { set: hasDue || !hasScheduled ? "due" : "scheduled", clear: [] };
}

/** Google stores due as RFC 3339 at midnight UTC; only the date part is meaningful. */
export function dueFromGoogle(due: string | undefined): string | null {
	if (!due) return null;
	const m = /^(\d{4}-\d{2}-\d{2})/.exec(due);
	return m ? m[1] : null;
}

export function dueToGoogle(due: string | null): string | null {
	if (!due) return null;
	const m = /^(\d{4}-\d{2}-\d{2})/.exec(due);
	return m ? `${m[1]}T00:00:00.000Z` : null;
}

/** Normalise any TaskNotes due value (date or datetime) to YYYY-MM-DD. */
export function normaliseDue(value: unknown): string | null {
	if (typeof value !== "string" && !(value instanceof Date)) return null;
	const s = value instanceof Date ? value.toISOString() : value;
	const m = /^(\d{4}-\d{2}-\d{2})/.exec(s.trim());
	return m ? m[1] : null;
}

// ---- Contexts --------------------------------------------------------------

export function normaliseContext(c: string): string {
	return c.trim().replace(/^@/, "");
}

/** First of a task's contexts that is mapped to a list, or null. */
export function pickMappedContext(contexts: string[], mapped: Set<string>): string | null {
	for (const c of contexts) {
		const n = normaliseContext(c);
		if (mapped.has(n)) return n;
	}
	return null;
}

/**
 * A note's contexts after its Google task changed lists from `previous` to `next`.
 * Only the old list's context is swapped (in place); other contexts, mapped or
 * not, are kept. Returns `existing` unchanged when the list didn't change, or
 * when the note had no mapped context (it stays out of list membership).
 */
export function moveContext(existing: string[], previous: string | null, next: string): string[] {
	if (previous === null || previous === next) return existing;
	const hasNext = existing.some((c) => normaliseContext(c) === next);
	const out: string[] = [];
	let replaced = false;
	for (const c of existing) {
		if (normaliseContext(c) === previous) {
			if (!replaced && !hasNext) out.push(next);
			replaced = true;
		} else {
			out.push(c);
		}
	}
	if (!replaced && !hasNext) out.unshift(next);
	return out;
}

// ---- Parent/subtask links ---------------------------------------------------

/** Wikilink to the note at this vault path, by basename (Obsidian resolves links by name). */
export function wikilinkTo(path: string): string {
	const base = path.split("/").pop() ?? path;
	return `[[${base.replace(/\.md$/, "")}]]`;
}

/** `existing` with `link` appended if it's new; unchanged if `link` is null or already present. */
export function withParentLink(existing: string[], link: string | null): string[] {
	if (!link || existing.includes(link)) return existing;
	return [...existing, link];
}

/** Off, Google → Obsidian only (add a projects link for a Google parent), or both ways. */
export type SubtaskLinkMode = "off" | "fromGoogle" | "both";

/** The link target of a `[[wikilink]]` entry (no alias or heading), or null for anything else. */
export function linkpathOf(entry: string): string | null {
	const m = /^\s*\[\[([^\]|#]+)/.exec(entry);
	return m ? m[1].trim() : null;
}

/**
 * The Google parent a task's note asks for. `candidates` are the Google IDs of
 * synced tasks its projects links point to that can be its parent, in order.
 * The current parent is kept while it's still linked; otherwise the first.
 */
export function wantedParent(candidates: string[], current: string | null): string | null {
	if (current && candidates.includes(current)) return current;
	return candidates[0] ?? null;
}

/**
 * The parent to set in Google (null = top level), or undefined to leave
 * Google's alone. `last` undefined means it was never tracked: Google's
 * nesting is adopted, never overwritten. When both sides changed, Google wins
 * unless the policy says Obsidian: a move doesn't update a task's modified
 * time, so "newest" can't tell which change came later.
 */
export function parentChange(
	wanted: string | null,
	remote: string | null,
	last: string | null | undefined,
	policy: ConflictPolicy,
): string | null | undefined {
	if (last === undefined || wanted === remote || wanted === last) return undefined;
	if (remote !== last && policy !== "obsidian") return undefined;
	return wanted;
}

// ---- Order -----------------------------------------------------------------

/** TaskNotes' default priorities, for when its own list can't be read. */
export const DEFAULT_PRIORITY_WEIGHTS: Record<string, number> = { none: 0, low: 1, normal: 2, high: 3 };

export interface OrderItem {
	id: string;
	/** Priority weight of the task's note, or null for a task with no note. */
	weight: number | null;
	date: string | null;
}

/**
 * Target order of sibling tasks given in their current Google order: tasks
 * with a note by priority weight (highest first), then date (soonest first,
 * undated last), ties kept in current order; tasks with no note last, as they are.
 */
export function targetOrder(items: OrderItem[]): string[] {
	const pos = new Map(items.map((t, i) => [t.id, i]));
	const byDate = (a: string | null, b: string | null) => (a === b ? 0 : !a ? 1 : !b ? -1 : a < b ? -1 : 1);
	const withNote = items.filter((t) => t.weight !== null)
		.sort((a, b) => (b.weight! - a.weight!) || byDate(a.date, b.date) || pos.get(a.id)! - pos.get(b.id)!);
	return [...withNote, ...items.filter((t) => t.weight === null)].map((t) => t.id);
}

/**
 * Fewest moves that turn `current` into `target` (same IDs): the longest run
 * already in target order stays put, and every other task, in target order,
 * goes right after its target predecessor (null = first).
 */
export function orderMoves(current: string[], target: string[]): { id: string; previous: string | null }[] {
	const rank = new Map(target.map((id, i) => [id, i]));
	const seq = current.map((id) => rank.get(id)!);
	// Longest increasing subsequence, O(n²): sibling lists are short.
	const len = seq.map(() => 1);
	const prev = seq.map(() => -1);
	for (let i = 0; i < seq.length; i++) {
		for (let j = 0; j < i; j++) {
			if (seq[j] < seq[i] && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
		}
	}
	const keep = new Set<string>();
	for (let i = len.indexOf(Math.max(0, ...len)); i >= 0; i = prev[i]) keep.add(current[i]);
	return target.flatMap((id, i) => (keep.has(id) ? [] : [{ id, previous: i ? target[i - 1] : null }]));
}

// ---- Filenames -------------------------------------------------------------

export function sanitiseFilename(title: string): string {
	const cleaned = title
		.replace(/[\\/:*?"<>|#^[\]]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 120);
	return cleaned || "Untitled task";
}

/** How TaskNotes names new task files. */
export interface FilenameConfig {
	storeTitleInFilename: boolean;
	/** TaskNotes' `taskFilenameFormat`: "title", "zettel", "timestamp", "uuid" or "custom". */
	format: string;
	/** TaskNotes' `customFilenameTemplate`, e.g. "{{title}}" or "_{{title}}". */
	customTemplate: string;
}

/** Values a filename template can use besides the title and the date. */
export interface FilenameContext {
	title: string;
	status: string;
	priority: string;
	context: string;
	due: string | null;
	scheduled: string | null;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/**
 * File name (without folder or ".md") for a new task note, following TaskNotes'
 * filename settings. Only the "custom" format is honoured; the other generated
 * formats fall back to the title, as before. Unknown template variables are
 * dropped, as TaskNotes does.
 */
export function taskFilename(c: FilenameContext, cfg: FilenameConfig, now: Date): string {
	const title = sanitiseFilename(c.title);
	if (cfg.storeTitleInFilename || cfg.format !== "custom" || !cfg.customTemplate.trim()) return title;
	const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
	const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
	const vars: Record<string, string> = {
		title,
		titleLower: title.toLowerCase(),
		titleUpper: title.toUpperCase(),
		titleSnake: title.toLowerCase().replace(/\s+/g, "_"),
		titleKebab: title.toLowerCase().replace(/\s+/g, "-"),
		date,
		time,
		timestamp: `${date}-${time}`,
		dateTime: `${date}-${time.slice(0, 4)}`,
		shortDate: date.slice(2).replace(/-/g, ""),
		year: String(now.getFullYear()),
		month: pad(now.getMonth() + 1),
		day: pad(now.getDate()),
		hour: pad(now.getHours()),
		minute: pad(now.getMinutes()),
		second: pad(now.getSeconds()),
		status: c.status,
		priority: c.priority,
		context: c.context,
		dueDate: c.due ?? "",
		scheduledDate: c.scheduled ?? "",
	};
	const filled = cfg.customTemplate.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (_, a: string | undefined, b: string | undefined) => vars[a ?? b ?? ""] ?? "");
	const name = sanitiseFilename(filled);
	return filled.trim() && name !== "Untitled task" ? name : title;
}
