import { test } from "node:test";
import assert from "node:assert/strict";
import { slowWarnings } from "../src/sync/timing";

test("a sync inside the limits gives no warning", () => {
	assert.deepEqual(slowWarnings({ google: 9_999, scan: 2_000, total: 30_000 }, 5), []);
});

test("each slow phase gives its own warning", () => {
	const w = slowWarnings({ google: 12_000, scan: 2_500, total: 31_000 }, 800);
	assert.equal(w.length, 3);
	assert.match(w[0], /Reading from Google took 12\.0 s/);
	assert.match(w[1], /Scanning the notes took 2\.5 s.*800 task note/);
});
