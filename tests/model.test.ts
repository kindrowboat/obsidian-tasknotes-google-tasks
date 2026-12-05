import { test } from "node:test";
import assert from "node:assert/strict";
import {
	linkpathOf,
	parentChange,
	wantedParent,
	parentAction,
	PendingSubtaskDecision,
	subtasksOf,
	appendToLog,
	SYNC_LOG_LIMIT,
	orderMoves,
	targetOrder,
	dateTargets,
	decodeGoogleNotes,
	dueFromGoogle,
	dueToGoogle,
	effectiveDate,
	encodeGoogleNotes,
	fingerprint,
	moveContext,
	normaliseDue,
	NotesTooLongError,
	parseList,
	pickMappedContext,
	resolve,
	sanitiseFilename,
	statusFromGoogle,
	StatusConfig,
	stripHeadingSections,
	extractSection,
	replaceSection,
	mergeExcluded,
	taskFilename,
	taskLinks,
	FilenameConfig,
	FilenameContext,
	SyncFields,
	GOOGLE_NOTES_LIMIT,
	wikilinkTo,
	withParentLink,
} from "../src/sync/model";
import { activeMappings, mergeLists } from "../src/sync/lists";

const cfg: StatusConfig = { defaultOpenStatus: "open", doneStatus: "done", completedStatuses: ["done", "cancelled"] };
const base: SyncFields = { title: "Buy milk", status: "open", date: "2026-11-20", notes: "Oat", context: "home" };

test("fingerprint changes with any synced field", () => {
	const f = fingerprint(base);
	assert.equal(f, fingerprint({ ...base }));
	for (const k of ["title", "status", "date", "notes", "context"] as const) {
		assert.notEqual(fingerprint({ ...base, [k]: "x" }), f, k);
	}
	assert.equal(fingerprint({ ...base, notes: "Oat\r\n" }), f, "line endings and trailing whitespace ignored");
});

test("resolve picks the side that changed", () => {
	const last = fingerprint(base);
	const changed = { ...base, title: "Buy oat milk" };
	assert.deepEqual(resolve(base, base, last, 0, 0), { kind: "none" });
	assert.deepEqual(resolve(changed, base, last, 0, 0), { kind: "push" });
	assert.deepEqual(resolve(base, changed, last, 0, 0), { kind: "pull" });
});

test("resolve uses modification time when both changed", () => {
	const last = fingerprint(base);
	const a = { ...base, title: "A" };
	const b = { ...base, title: "B" };
	assert.deepEqual(resolve(a, b, last, 200, 100), { kind: "push" });
	assert.deepEqual(resolve(a, b, last, 100, 200), { kind: "pull" });
	assert.deepEqual(resolve(a, b, undefined, 100, 200), { kind: "pull" }, "no record counts as both changed");
});

test("resolve conflict policy only decides when both changed", () => {
	const last = fingerprint(base);
	const a = { ...base, title: "A" };
	const b = { ...base, title: "B" };
	assert.deepEqual(resolve(a, b, last, 100, 200, "obsidian"), { kind: "push" });
	assert.deepEqual(resolve(a, b, last, 200, 100, "google"), { kind: "pull" });
	assert.deepEqual(resolve(base, b, last, 200, 100, "obsidian"), { kind: "pull" }, "only Google changed");
	assert.deepEqual(resolve(a, base, last, 100, 200, "google"), { kind: "push" }, "only Obsidian changed");
});

test("in-progress status round-trips through Google notes", () => {
	const encoded = encodeGoogleNotes({ ...base, status: "in-progress" }, cfg);
	assert.equal(encoded, "Oat\n\n[tasknotes: status=in-progress]");
	const decoded = decodeGoogleNotes(encoded);
	assert.deepEqual(decoded, { notes: "Oat", status: "in-progress" });
	assert.equal(statusFromGoogle("needsAction", decoded.status, cfg), "in-progress");
});

test("default and completed statuses need no marker", () => {
	assert.equal(encodeGoogleNotes(base, cfg), "Oat");
	assert.equal(encodeGoogleNotes({ ...base, status: "done" }, cfg), "Oat");
	assert.equal(encodeGoogleNotes({ ...base, notes: "", status: "waiting" }, cfg), "[tasknotes: status=waiting]");
});

test("Google status mapping", () => {
	assert.equal(statusFromGoogle("completed", null, cfg), "done");
	assert.equal(statusFromGoogle("completed", "cancelled", cfg), "cancelled");
	assert.equal(statusFromGoogle("completed", "in-progress", cfg), "done", "completing in Google overrides an open marker");
	assert.equal(statusFromGoogle("needsAction", null, cfg), "open");
	assert.equal(statusFromGoogle("needsAction", "done", cfg), "open", "reopening in Google overrides a done marker");
});

test("notes over Google's limit are refused, not truncated", () => {
	const long = "x".repeat(GOOGLE_NOTES_LIMIT + 100);
	assert.throws(() => encodeGoogleNotes({ ...base, notes: long }, cfg), NotesTooLongError);
	try {
		encodeGoogleNotes({ ...base, title: "Buy milk", notes: long }, cfg);
		assert.fail("expected throw");
	} catch (e) {
		assert.match((e as Error).message, /Buy milk/);
		assert.match((e as Error).message, new RegExp(String(long.length)));
	}
});

test("excluded heading sections are stripped before checking the limit", () => {
	const notes = `Keep this.\n\n## Daybook\n${"x".repeat(GOOGLE_NOTES_LIMIT)}\n\n## Keep\nAlso kept.`;
	assert.equal(encodeGoogleNotes({ ...base, notes }, cfg, ["Daybook"]), "Keep this.\n\n## Keep\nAlso kept.");
	assert.throws(() => encodeGoogleNotes({ ...base, notes }, cfg), NotesTooLongError, "not stripped without the setting");
});

test("stripHeadingSections removes a heading through the next same-or-shallower one", () => {
	const body = "Intro\n\n## Plan\nStep 1\nStep 2\n\n## Notes\nKeep this\n\n### Sub\nDeeper";
	assert.equal(stripHeadingSections(body, ["Plan"]), "Intro\n\n## Notes\nKeep this\n\n### Sub\nDeeper");
	assert.equal(stripHeadingSections(body, []), body, "no headings configured: unchanged");
	assert.equal(stripHeadingSections(body, ["plan"]), stripHeadingSections(body, ["Plan"]), "case-insensitive");
});

test("extractSection returns only the first matching section's content", () => {
	const body = "Intro\n\n## Task Description\nLine 1\nLine 2\n\n## Daybook\nPrivate stuff\n\n## Task Description\nSecond (ignored)";
	assert.equal(extractSection(body, "Task Description"), "Line 1\nLine 2");
	assert.equal(extractSection(body, "Missing"), "", "heading not present yet");
	assert.equal(extractSection(body, ""), body, "no heading configured: whole body");
});

test("replaceSection rewrites only the named section, leaving the rest untouched", () => {
	const body = "## Task Description\nOld\n\n## Daybook\nPrivate stuff";
	assert.equal(replaceSection(body, "Task Description", "New"), "## Task Description\nNew\n## Daybook\nPrivate stuff");
	assert.equal(replaceSection("Some local notes", "Task Description", "New"),
		"Some local notes\n\n## Task Description\nNew", "adds the heading when it's missing");
	assert.equal(replaceSection("", "Task Description", "New"), "## Task Description\nNew", "empty note: just the section");
});

test("mergeExcluded keeps excluded sections verbatim and replaces the rest in one place", () => {
	const body = "Old free text\nmore of it\n\n## Daybook\nPrivate stuff\n\n## Keep too\nAlso excluded";
	assert.equal(
		mergeExcluded(body, ["Daybook", "Keep too"], "New free text"),
		"New free text\n## Daybook\nPrivate stuff\n\n## Keep too\nAlso excluded",
	);
	assert.equal(mergeExcluded("whatever", [], "New"), "New", "no headings configured: synced content wins outright");
	assert.equal(mergeExcluded("## Daybook\nOnly a private section", ["Daybook"], "New"),
		"## Daybook\nOnly a private section\nNew", "nothing non-excluded to replace: content is appended");
});

test("parseList splits and trims a comma-separated setting", () => {
	assert.deepEqual(parseList("Plan, Daybook ,, "), ["Plan", "Daybook"]);
	assert.deepEqual(parseList(""), []);
});

test("due dates", () => {
	assert.equal(dueFromGoogle("2026-11-20T00:00:00.000Z"), "2026-11-20");
	assert.equal(dueFromGoogle(undefined), null);
	assert.equal(dueToGoogle("2026-11-20"), "2026-11-20T00:00:00.000Z");
	assert.equal(dueToGoogle(null), null);
	assert.equal(normaliseDue("2026-11-20T17:00:00"), "2026-11-20");
	assert.equal(normaliseDue(42), null);
});

test("contexts", () => {
	const mapped = new Set(["home", "work"]);
	assert.equal(pickMappedContext(["errands", "@work", "home"], mapped), "work");
	assert.equal(pickMappedContext(["errands"], mapped), null);
});

test("taskLinks keeps every link that has a URL, in order", () => {
	assert.deepEqual(taskLinks(undefined), []);
	assert.deepEqual(taskLinks([]), []);
	assert.deepEqual(
		taskLinks([{ description: "no url" }, { link: "https://mail.google.com/x" }, { link: "https://docs.google.com/y" }]),
		["https://mail.google.com/x", "https://docs.google.com/y"],
	);
});

test("filenames", () => {
	assert.equal(sanitiseFilename("a/b: c?"), "a b c");
	assert.equal(sanitiseFilename("  "), "Untitled task");
});

test("mergeLists keeps mappings and flags missing lists", () => {
	const merged = mergeLists(
		[{ listId: "1", listTitle: "Old", context: "home", enabled: true, present: true },
			{ listId: "2", listTitle: "Gone", context: "work", enabled: true, present: true }],
		[{ id: "1", title: "Home", updated: "" }, { id: "3", title: "New", updated: "" }],
	);
	assert.deepEqual(merged, [
		{ listId: "1", listTitle: "Home", context: "home", enabled: true, present: true },
		{ listId: "3", listTitle: "New", context: "", enabled: false, present: true },
		{ listId: "2", listTitle: "Gone", context: "work", enabled: true, present: false },
	]);
	assert.equal(activeMappings(merged).length, 1);
});

test("activeMappings rejects a context used twice", () => {
	assert.throws(() => activeMappings([
		{ listId: "1", listTitle: "A", context: "home", enabled: true, present: true },
		{ listId: "2", listTitle: "B", context: "@home", enabled: true, present: true },
	]), /mapped to both/);
});

test("effective date per mapping", () => {
	assert.equal(effectiveDate("2026-11-20", "2026-11-13", "due-or-scheduled"), "2026-11-20");
	assert.equal(effectiveDate(null, "2026-11-13", "due-or-scheduled"), "2026-11-13");
	assert.equal(effectiveDate(null, null, "due-or-scheduled"), null);
	assert.equal(effectiveDate("2026-11-20", "2026-11-13", "scheduled"), "2026-11-13");
	assert.equal(effectiveDate(null, "2026-11-13", "due"), null);
});

test("incoming date goes back to the property it came from", () => {
	const d = "2026-11-21";
	assert.deepEqual(dateTargets("due-or-scheduled", true, true, d), { set: "due", clear: [] });
	assert.deepEqual(dateTargets("due-or-scheduled", false, true, d), { set: "scheduled", clear: [] });
	assert.deepEqual(dateTargets("due-or-scheduled", false, false, d), { set: "due", clear: [] }, "new notes get a due date");
	assert.deepEqual(dateTargets("due-or-scheduled", true, true, null), { set: null, clear: ["due", "scheduled"] });
	assert.deepEqual(dateTargets("scheduled", true, false, d), { set: "scheduled", clear: [] });
	assert.deepEqual(dateTargets("due", true, true, null), { set: null, clear: ["due"] });
});

test("contexts are left alone when the list doesn't change", () => {
	const existing = ["@home", "school", "errands"];
	assert.equal(moveContext(existing, "home", "home"), existing, "same object: nothing rewritten");
	assert.equal(moveContext(existing, null, "work"), existing, "no mapped context: membership untouched");
});

test("a list move swaps only the old list's context, in place", () => {
	assert.deepEqual(moveContext(["errands", "home", "school"], "home", "work"), ["errands", "work", "school"]);
	assert.deepEqual(moveContext(["home", "school"], "home", "school"), ["school"], "new context already present");
	assert.deepEqual(moveContext(["@home"], "home", "work"), ["work"]);
});

test("wikilinkTo uses the note's basename, any folder", () => {
	assert.equal(wikilinkTo("TaskNotes/Tasks/Buy milk.md"), "[[Buy milk]]");
	assert.equal(wikilinkTo("Buy milk.md"), "[[Buy milk]]");
});

test("withParentLink adds a new link but never duplicates or touches others", () => {
	assert.deepEqual(withParentLink(["[[Groceries]]"], "[[Parent]]"), ["[[Groceries]]", "[[Parent]]"]);
	assert.equal(withParentLink(["[[Parent]]"], "[[Parent]]")[0], "[[Parent]]", "already present: unchanged");
	const existing = ["[[Groceries]]"];
	assert.equal(withParentLink(existing, null), existing, "no parent known: unchanged");
});

test("taskFilename follows TaskNotes' custom template", () => {
	const ctx: FilenameContext = { title: "Buy milk", status: "open", priority: "normal", context: "home", due: "2026-11-20", scheduled: null };
	const now = new Date(2026, 10, 16, 9, 5, 7);
	const custom = (customTemplate: string): FilenameConfig => ({ storeTitleInFilename: false, format: "custom", customTemplate });
	assert.equal(taskFilename(ctx, custom("_{{title}}"), now), "_Buy milk");
	assert.equal(taskFilename(ctx, custom("{{date}} {title}"), now), "2026-11-16 Buy milk");
	assert.equal(taskFilename(ctx, custom("{{context}}-{{titleKebab}}-{{dueDate}}"), now), "home-buy-milk-2026-11-20");
	assert.equal(taskFilename({ ...ctx, title: "a/b: c?" }, custom("_{{title}}"), now), "_a b c");
	// Unknown variables are dropped; a template that leaves nothing falls back to the title.
	assert.equal(taskFilename(ctx, custom("{{unknown}}{{title}}"), now), "Buy milk");
	assert.equal(taskFilename(ctx, custom("{{unknown}}"), now), "Buy milk");
	// A path separator in the template never makes a subfolder.
	assert.equal(taskFilename(ctx, custom("{{year}}/{{title}}"), now), "2026 Buy milk");
	// Title-in-filename and the non-custom formats keep the title.
	assert.equal(taskFilename(ctx, { ...custom("_{{title}}"), storeTitleInFilename: true }, now), "Buy milk");
	assert.equal(taskFilename(ctx, { ...custom("_{{title}}"), format: "zettel" }, now), "Buy milk");
	assert.equal(taskFilename(ctx, custom("  "), now), "Buy milk");
});

test("subtasksOf finds direct, not-deleted subtasks, optionally only open ones", () => {
	const tasks = [
		{ id: "p", status: "needsAction" },
		{ id: "a", parent: "p", status: "needsAction" },
		{ id: "b", parent: "p", status: "completed" },
		{ id: "c", parent: "p", status: "needsAction", deleted: true },
		{ id: "d", parent: "other", status: "needsAction" },
	];
	assert.deepEqual(subtasksOf(tasks, "p", false), ["a", "b"]);
	assert.deepEqual(subtasksOf(tasks, "p", true), ["a"]);
});

test("parentAction uses the setting, holds and records a question for ask, then uses the answer", () => {
	const pending: Record<string, PendingSubtaskDecision> = {};
	assert.equal(parentAction("google", pending, "p", "complete", "P"), "google");
	assert.equal(parentAction("unnest", pending, "p", "complete", "P"), "unnest");
	assert.deepEqual(pending, {}, "non-ask settings record nothing");
	assert.equal(parentAction("ask", pending, "p", "complete", "P"), "hold");
	assert.deepEqual(pending.p, { kind: "complete", title: "P" });
	pending.p.asked = true;
	assert.equal(parentAction("ask", pending, "p", "complete", "P"), "hold");
	assert.equal(pending.p.asked, true, "asking again keeps the existing question");
	pending.p.answer = "unnest";
	assert.equal(parentAction("ask", pending, "p", "complete", "P"), "unnest");
	assert.equal(parentAction("ask", pending, "p", "delete", "P"), "hold", "an answer for completing doesn't apply to deleting");
	assert.deepEqual(pending.p, { kind: "delete", title: "P" });
});

test("linkpathOf reads the target of a wikilink entry only", () => {
	assert.equal(linkpathOf("[[Buy milk]]"), "Buy milk");
	assert.equal(linkpathOf("[[Tasks/Buy milk|milk]]"), "Tasks/Buy milk");
	assert.equal(linkpathOf("[[Buy milk#Notes]]"), "Buy milk");
	assert.equal(linkpathOf("plain text"), null);
});

test("wantedParent keeps a still-linked current parent, else takes the first", () => {
	assert.equal(wantedParent(["a", "b"], "b"), "b");
	assert.equal(wantedParent(["a", "b"], "c"), "a");
	assert.equal(wantedParent([], "c"), null);
});

test("parentChange: first sight adopts Google, one-sided changes flow, conflicts follow the policy", () => {
	assert.equal(parentChange("a", null, undefined, "newest"), undefined, "never tracked: never overwrite Google");
	assert.equal(parentChange("a", "a", "b", "newest"), undefined, "already matches");
	assert.equal(parentChange("a", null, null, "newest"), "a", "linked in Obsidian");
	assert.equal(parentChange(null, "a", "a", "newest"), null, "link removed in Obsidian: to top level");
	assert.equal(parentChange("a", "b", "a", "newest"), undefined, "only Google changed");
	assert.equal(parentChange("c", "b", "a", "newest"), undefined, "both changed: Google wins under newest");
	assert.equal(parentChange("c", "b", "a", "google"), undefined);
	assert.equal(parentChange("c", "b", "a", "obsidian"), "c");
});

test("appendToLog keeps only runs that changed something, newest first, capped", () => {
	assert.deepEqual(appendToLog([], { events: [], errors: [] }, 1), [], "no-op run adds nothing");
	const one = appendToLog([], { events: ["Created in Google: A"], errors: [] }, 1);
	assert.deepEqual(one, [{ time: 1, events: ["Created in Google: A"], errors: [] }]);
	const err = appendToLog(one, { events: [], errors: ["x: boom"] }, 2);
	assert.equal(err[0].time, 2);
	assert.equal(appendToLog(err, { events: [], errors: ["x: boom"] }, 3), err, "same errors again adds nothing");
	let log = err;
	for (let i = 0; i < SYNC_LOG_LIMIT + 5; i++) log = appendToLog(log, { events: [`e${i}`], errors: [] }, 10 + i);
	assert.equal(log.length, SYNC_LOG_LIMIT);
	assert.deepEqual(log[0].events, [`e${SYNC_LOG_LIMIT + 4}`]);
});

test("targetOrder: priority weight, then date (undated last), then current order; no-note tasks last", () => {
	assert.deepEqual(targetOrder([
		{ id: "g", weight: null, date: null },
		{ id: "a", weight: 2, date: "2026-12-10" },
		{ id: "b", weight: 3, date: null },
		{ id: "c", weight: 2, date: "2026-12-05" },
		{ id: "d", weight: 2, date: null },
		{ id: "e", weight: 2, date: "2026-12-05" },
	]), ["b", "c", "e", "a", "d", "g"]);
});

test("orderMoves reaches the target with the fewest moves", () => {
	const apply = (current: string[], moves: { id: string; previous: string | null }[]) => {
		let list = [...current];
		for (const m of moves) {
			list = list.filter((x) => x !== m.id);
			list.splice(m.previous ? list.indexOf(m.previous) + 1 : 0, 0, m.id);
		}
		return list;
	};
	assert.deepEqual(orderMoves(["a", "b", "c"], ["a", "b", "c"]), [], "already in order");
	assert.deepEqual(orderMoves(["a", "b", "c", "d"], ["b", "c", "d", "a"]), [{ id: "a", previous: "d" }], "one task to the bottom is one move");
	for (const [cur, tgt] of [
		[["a", "b", "c", "d", "e"], ["e", "d", "c", "b", "a"]],
		[["c", "a", "e", "b", "d"], ["a", "b", "c", "d", "e"]],
		[["b", "a"], ["a", "b"]],
	]) {
		const moves = orderMoves(cur, tgt);
		assert.deepEqual(apply(cur, moves), tgt);
	}
	assert.equal(orderMoves(["c", "a", "e", "b", "d"], ["a", "b", "c", "d", "e"]).length, 2);
});
