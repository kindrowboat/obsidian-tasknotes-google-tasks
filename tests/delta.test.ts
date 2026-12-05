import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeDelta, needsFullCheck, toMap, type ListCache } from "../src/sync/delta";
import type { GoogleTask } from "../src/google/tasksApi";

const task = (id: string, extra: Partial<GoogleTask> = {}): GoogleTask => ({ id, title: id, status: "needsAction", updated: "2026-01-01T00:00:00Z", ...extra });
const H = 3_600_000;
const entry = (fullAt: number): ListCache => ({ tasks: {}, cursor: 0, fullAt });

test("a whole read is due without a cache, when it is old, when the clock went back, or when hours is 0", () => {
	assert.equal(needsFullCheck(undefined, 1000, 24), true);
	assert.equal(needsFullCheck(entry(0), 23 * H, 24), false);
	assert.equal(needsFullCheck(entry(0), 24 * H, 24), true);
	assert.equal(needsFullCheck(entry(5 * H), 1 * H, 24), true, "a clock that went back is not trusted");
	assert.equal(needsFullCheck(entry(0), 1, 0), true);
	assert.equal(needsFullCheck(entry(0), 1, Number.NaN), true);
});

test("changes replace their old copy, a deleted task stays marked deleted, untouched tasks stay", () => {
	const before = toMap([task("a"), task("b"), task("c")]);
	const after = mergeDelta(before, [task("a", { title: "a2" }), task("b", { deleted: true }), task("d")]);
	assert.equal(after.a.title, "a2");
	assert.equal(after.b.deleted, true);
	assert.equal(after.c.title, "c");
	assert.equal(Object.keys(after).length, 4);
	assert.equal(before.a.title, "a", "the remembered copy is not changed in place");
});
