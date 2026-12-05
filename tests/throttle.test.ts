import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_RETRIES, retryDelayMs, shouldRetry } from "../src/google/throttle";
import { pickListSlice } from "../src/sync/lists";

test("a retry waits for Retry-After when Google sends it, else backs off, and never waits long", () => {
	assert.equal(retryDelayMs(0, "3"), 3000);
	assert.equal(retryDelayMs(2, 5), 5000);
	assert.equal(retryDelayMs(0, "999"), 60_000);
	assert.equal(retryDelayMs(0), 1000);
	assert.equal(retryDelayMs(3, null), 8000);
	assert.equal(retryDelayMs(10, ""), 30_000);
	assert.equal(retryDelayMs(1, "soon"), 2000, "a header that is not a number is ignored");
});

test("429 is retried for any method, 503 for reads only, and never past the limit", () => {
	assert.equal(shouldRetry(429, "POST", 0), true);
	assert.equal(shouldRetry(503, "GET", 0), true);
	assert.equal(shouldRetry(503, "POST", 0), false, "a write may have gone through");
	assert.equal(shouldRetry(500, "GET", 0), false);
	assert.equal(shouldRetry(429, "GET", MAX_RETRIES), false);
});

const lists = ["c", "a", "d", "b"].map((listId) => ({ listId }));

test("0 lists per sync, or enough to cover them all, checks every list", () => {
	assert.deepEqual(pickListSlice(lists, 3, 0).slice.map((l) => l.listId), ["a", "b", "c", "d"]);
	assert.equal(pickListSlice(lists, 3, 0).next, 0);
	assert.equal(pickListSlice(lists, 1, 4).slice.length, 4);
	assert.equal(pickListSlice(lists, 1, 9).slice.length, 4);
});

test("a number of lists per sync goes round in turn, and every list gets its turn", () => {
	let cursor = 0;
	const seen: string[][] = [];
	for (let i = 0; i < 4; i++) {
		const r = pickListSlice(lists, cursor, 3);
		seen.push(r.slice.map((l) => l.listId));
		cursor = r.next;
	}
	assert.deepEqual(seen, [["a", "b", "c"], ["d", "a", "b"], ["c", "d", "a"], ["b", "c", "d"]]);
	assert.deepEqual(new Set(seen.flat()), new Set(["a", "b", "c", "d"]));
});

test("a bad cursor is safe: negative, too big, or not a number", () => {
	assert.deepEqual(pickListSlice(lists, -1, 1).slice.map((l) => l.listId), ["d"]);
	assert.deepEqual(pickListSlice(lists, 9, 1).slice.map((l) => l.listId), ["b"]);
	assert.deepEqual(pickListSlice(lists, Number.NaN, 1).slice.map((l) => l.listId), ["a"]);
	assert.deepEqual(pickListSlice([], 0, 2).slice, []);
});
