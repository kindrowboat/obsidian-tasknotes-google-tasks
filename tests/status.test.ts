import { test } from "node:test";
import assert from "node:assert/strict";
import { changesLine, describeSummary, minutesLabel, statusView, type StatusInput } from "../src/status";
import type { SyncSummary } from "../src/sync/engine";

const NOW = 1_800_000_000_000;
const clock = () => "14:32";
const summary = (over: Partial<SyncSummary> = {}): SyncSummary => ({ pushed: 0, pulled: 0, createdLocal: 0, createdRemote: 0, deletedLocal: 0, deletedRemote: 0, completedRemote: 0, errors: [], events: [], ...over });
const input = (over: Partial<StatusInput> = {}): StatusInput => ({
	now: NOW, signedIn: true, signInEnded: false, syncing: false, autoSync: true, lastSync: NOW - 5 * 60_000, nextAutoSync: NOW + 3 * 60_000,
	lastRun: summary(), lastFailure: null, pendingDecisions: 0, ...over,
});

test("the text style keeps today's text: the time of the last sync", () => {
	assert.equal(statusView(input(), "text", clock).text, "Google Tasks: 14:32");
	assert.equal(statusView(input({ lastSync: 0 }), "text", clock).text, "Google Tasks: never");
	assert.equal(statusView(input({ syncing: true }), "text", clock).text, "Google Tasks: syncing…");
	assert.equal(statusView(input({ signInEnded: true }), "text", clock).text, "Google Tasks: sign in needed");
});

test("the state follows a clear order: syncing, ended, signed out, error, paused, idle", () => {
	assert.equal(statusView(input({ syncing: true, signInEnded: true }), "text", clock).kind, "syncing");
	assert.equal(statusView(input({ signInEnded: true, signedIn: false }), "text", clock).kind, "sign-in-ended");
	assert.equal(statusView(input({ signedIn: false }), "text", clock).kind, "signed-out");
	assert.equal(statusView(input({ lastFailure: "offline", autoSync: false }), "text", clock).kind, "error");
	assert.equal(statusView(input({ lastRun: summary({ errors: ["x"] }) }), "text", clock).kind, "error");
	assert.equal(statusView(input({ autoSync: false }), "text", clock).kind, "paused");
	assert.equal(statusView(input(), "text", clock).kind, "idle");
});

test("errors, decisions and a pause show as short suffixes in the text style", () => {
	const v = statusView(input({ lastRun: summary({ errors: ["a", "b"] }), pendingDecisions: 1, autoSync: false }), "text", clock);
	assert.equal(v.text, "Google Tasks: 14:32 · 2 errors · 1 to decide");
	assert.equal(statusView(input({ autoSync: false }), "text", clock).text, "Google Tasks: 14:32 · paused");
	assert.match(statusView(input({ lastRun: summary({ errors: ["a"] }) }), "text", clock).text, /1 error$/);
});

test("the icon style shows no text unless something needs attention, then only the number", () => {
	assert.equal(statusView(input(), "icon", clock).text, "");
	assert.equal(statusView(input({ lastRun: summary({ errors: ["a", "b"] }), pendingDecisions: 1 }), "icon", clock).text, "3");
	assert.equal(statusView(input({ signInEnded: true }), "icon", clock).text, "", "the icon colour says it, and the tooltip explains");
});

test("the compact and icon styles use the same task icon when idle", () => {
	assert.equal(statusView(input(), "icon", clock).icon, "check-square");
	assert.equal(statusView(input(), "compact", clock).icon, "check-square");
});

test("the compact style shows a task icon and the letter G, with the number when something needs attention", () => {
	const idle = statusView(input(), "compact", clock);
	assert.equal(idle.text, "G");
	assert.equal(idle.icon, "check-square");
	assert.equal(statusView(input({ lastRun: summary({ errors: ["a"] }), pendingDecisions: 2 }), "compact", clock).text, "G 3");
	assert.equal(statusView(input({ syncing: true }), "compact", clock).icon, "refresh-cw", "other states keep their own icon");
	assert.equal(statusView(input({ syncing: true }), "compact", clock).spin, true);
	assert.equal(statusView(input({ autoSync: false }), "compact", clock).icon, "pause");
});

test("each state has its own icon and tone, and only syncing spins", () => {
	const v = (o: Partial<StatusInput>) => statusView(input(o), "icon", clock);
	assert.deepEqual([v({ syncing: true }).icon, v({ syncing: true }).spin], ["refresh-cw", true]);
	assert.equal(v({}).icon, "check-square");
	assert.deepEqual([v({ signInEnded: true }).icon, v({ signInEnded: true }).tone], ["alert-triangle", "error"]);
	assert.deepEqual([v({ signedIn: false }).icon, v({ signedIn: false }).tone], ["log-in", "warn"]);
	assert.deepEqual([v({ autoSync: false }).icon, v({ autoSync: false }).tone], ["pause", "muted"]);
	assert.equal(v({}).spin, false);
	assert.equal(v({ pendingDecisions: 2 }).tone, "warn", "a pending decision is worth a glance even when synced");
});

test("the tooltip says what is wrong, when it last ran, what it changed, and when it runs next", () => {
	const lines = statusView(input({ lastRun: summary({ pushed: 2, pulled: 1 }), pendingDecisions: 2 }), "icon", clock).lines;
	assert.equal(lines[0], "Up to date.");
	assert.ok(lines.includes("Last sync 14:32 (5 minutes ago)."));
	assert.ok(lines.includes("It changed: 1 updated from Google, 2 updated in Google."));
	assert.ok(lines.includes("Next automatic sync in 3 minutes."));
	assert.ok(lines.includes("2 subtask decisions waiting."));
});

test("a failed sync shows why, and a paused sync shows no next time", () => {
	const failed = statusView(input({ lastFailure: "Network request failed" }), "icon", clock).lines;
	assert.equal(failed[0], "The last sync failed: Network request failed");
	const paused = statusView(input({ autoSync: false }), "icon", clock).lines;
	assert.ok(!paused.some((l) => l.startsWith("Next automatic sync")));
});

test("a due sync and never-synced read naturally", () => {
	assert.ok(statusView(input({ nextAutoSync: NOW - 1 }), "icon", clock).lines.includes("Next automatic sync is due."));
	assert.equal(statusView(input({ lastSync: 0 }), "icon", clock).lines[0], "Not synced yet.");
});

test("minutesLabel rounds to minutes or hours", () => {
	assert.equal(minutesLabel(20_000), "less than a minute");
	assert.equal(minutesLabel(60_000), "1 minute");
	assert.equal(minutesLabel(45 * 60_000), "45 minutes");
	assert.equal(minutesLabel(120 * 60_000), "2 hours");
});

test("describeSummary keeps the wording of the sync notice", () => {
	assert.equal(describeSummary(summary()), "Google Tasks sync: everything up to date.");
	assert.equal(describeSummary(summary({ createdLocal: 2, deletedRemote: 1 })), "Google Tasks sync: 2 imported, 1 removed from Google.");
	assert.equal(changesLine(summary()), "");
});
