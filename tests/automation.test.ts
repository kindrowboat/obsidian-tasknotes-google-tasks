import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore: a plain JavaScript script with no type file
import { buildCode, fullCode, parseArgs, parseOutput, UsageError } from "../scripts/tngt-lists.mjs";

/** Run the code the script sends to Obsidian against a fake app, and return what the plugin function was called with. */
async function run(argv: string[], plugin: Record<string, unknown>) {
	const code: string = fullCode(buildCode(parseArgs(argv)));
	const app = { plugins: { plugins: { "tasknotes-google-tasks": plugin } } };
	return JSON.parse(await new Function("app", `return ${code}`)(app));
}

test("parseArgs reads values and flags, and the command can come anywhere", () => {
	const a = parseArgs(["--vault", "My Vault", "create-list", "--context", "work", "--title", "Trabalho", "--yes", "--json"]);
	assert.equal(a.command, "create-list");
	assert.equal(a.vault, "My Vault");
	assert.deepEqual(a.values, { context: "work", title: "Trabalho" });
	assert.equal(a.json, true);
	assert.ok(a.flags.has("yes"));
});

test("parseArgs refuses a typo, a missing value and a stray word", () => {
	assert.throws(() => parseArgs(["lists", "--contxt", "a"]), UsageError);
	assert.throws(() => parseArgs(["create-list", "--context"]), UsageError);
	assert.throws(() => parseArgs(["create-list", "--context", "--yes"]), UsageError);
	assert.throws(() => parseArgs(["lists", "extra"]), UsageError);
});

test("create-list refuses to run without --yes, and without a context", () => {
	assert.throws(() => buildCode(parseArgs(["create-list", "--context", "work"])), /--yes/);
	assert.throws(() => buildCode(parseArgs(["create-list", "--yes"])), /--context/);
});

test("map needs a list and a change, and --enabled is true or false", () => {
	assert.throws(() => buildCode(parseArgs(["map", "--context", "x"])), /--id or --title/);
	assert.throws(() => buildCode(parseArgs(["map", "--title", "A"])), /--context, --enabled, or both/);
	assert.throws(() => buildCode(parseArgs(["map", "--title", "A", "--enabled", "yes"])), /true or false/);
});

test("a value can never become code: quotes, newlines and backticks arrive as plain text", async () => {
	const nasty = "\"); globalThis.pwned = 1; (\"\n`${1+1}`";
	let got: unknown[] = [];
	const out = await run(["create-list", "--context", nasty, "--title", nasty, "--yes"], { createList: async (...a: unknown[]) => { got = a; return { ok: true, message: "done" }; } });
	assert.deepEqual(got, [nasty, nasty]);
	assert.equal(out.ok, true);
	assert.equal((globalThis as Record<string, unknown>).pwned, undefined);
});

test("map passes only what was given, and turns --enabled into a boolean", async () => {
	let got: unknown;
	await run(["map", "--title", "Trabalho", "--enabled", "true"], { mapList: async (c: unknown) => { got = c; return { ok: true, message: "" }; } });
	assert.deepEqual(JSON.parse(JSON.stringify(got)), { title: "Trabalho", enabled: true });
});

test("lists refreshes first unless told not to", async () => {
	const calls: string[] = [];
	const plugin = { refreshLists: async () => { calls.push("refresh"); }, getLists: () => { calls.push("get"); return []; } };
	await run(["lists"], plugin);
	await run(["lists", "--no-refresh"], plugin);
	assert.deepEqual(calls, ["refresh", "get", "get"]);
});

test("a vault without the plugin gives a clear error", async () => {
	const code: string = fullCode(buildCode(parseArgs(["sync"])));
	await assert.rejects(() => new Function("app", `return ${code}`)({ plugins: { plugins: {} } }), /not loaded in this vault/);
});

test("parseOutput reads a result, and treats anything else as an error", () => {
	assert.deepEqual(parseOutput('=> {"ok":true}\n'), { payload: { ok: true } });
	assert.match(parseOutput("Error: boom\n").error, /boom/);
	assert.match(parseOutput("(no output)\n").error, /returned nothing/);
	assert.match(parseOutput("").error, /printed nothing/);
	assert.match(parseOutput("=> not json").error, /not JSON/);
});
