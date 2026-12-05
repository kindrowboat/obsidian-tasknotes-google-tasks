import { test } from "node:test";
import assert from "node:assert/strict";
import { readJsonObject, type TextAdapter } from "../src/safeJson";

function fakeAdapter(files: Record<string, string>, opts: { readFails?: boolean } = {}) {
	const writes: string[] = [];
	const adapter: TextAdapter = {
		exists: async (p) => p in files,
		read: async (p) => { if (opts.readFails) throw new Error("EIO"); return files[p]; },
		write: async (p, d) => { writes.push(p); files[p] = d; },
	};
	return { adapter, files, writes };
}
const DEFAULTS = { records: {} as Record<string, number>, ids: [] as string[], flag: false };

test("no file gives the defaults and writes nothing", async () => {
	const { adapter, writes } = fakeAdapter({});
	assert.deepEqual(await readJsonObject(adapter, "s.json", DEFAULTS), DEFAULTS);
	assert.deepEqual(writes, []);
});

test("a valid file is merged over the defaults, and missing fields come from the defaults", async () => {
	const { adapter, writes } = fakeAdapter({ "s.json": JSON.stringify({ records: { a: 1 } }) });
	assert.deepEqual(await readJsonObject(adapter, "s.json", DEFAULTS), { records: { a: 1 }, ids: [], flag: false });
	assert.deepEqual(writes, []);
});

test("the result never shares objects with the defaults", async () => {
	const { adapter } = fakeAdapter({ "s.json": "{}" });
	const out = await readJsonObject(adapter, "s.json", DEFAULTS);
	out.ids.push("x");
	out.records.a = 1;
	assert.equal(JSON.stringify(DEFAULTS), JSON.stringify({ records: {}, ids: [], flag: false }));
	const missing = await readJsonObject(fakeAdapter({}).adapter, "s.json", DEFAULTS);
	missing.ids.push("y");
	assert.equal(DEFAULTS.ids.length, 0);
});

for (const [name, text] of [["truncated JSON", '{"records": {"a": 1'], ["not JSON", "garbage"], ["an array", "[1,2]"], ["null", "null"], ["empty text", ""]] as const) {
	test(`${name}: the text is backed up, the original is left in place, and the defaults come back`, async () => {
		const { adapter, files, writes } = fakeAdapter({ "s.json": text });
		assert.deepEqual(await readJsonObject(adapter, "s.json", DEFAULTS), DEFAULTS);
		assert.equal(writes.length, 1);
		assert.match(writes[0], /^s\.json\.corrupt-\d+$/);
		assert.equal(files[writes[0]], text, "the backup holds the exact original text");
		assert.equal(files["s.json"], text, "the original is not touched here");
	});
}

test("a file that exists but can't be read throws, so the next save can't overwrite it", async () => {
	const { adapter, writes } = fakeAdapter({ "s.json": "{}" }, { readFails: true });
	await assert.rejects(() => readJsonObject(adapter, "s.json", DEFAULTS), /EIO/);
	assert.deepEqual(writes, []);
});
