import { test } from "node:test";
import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// secretsStore.ts imports "obsidian", which only exists inside the app. Give it the one function it uses.
const load = (Module as any)._load;
(Module as any)._load = function (request: string, ...rest: unknown[]) {
	return request === "obsidian" ? { normalizePath: (p: string) => p } : load.call(this, request, ...rest);
};
const { createSecretsStore } = require("../src/secretsStore") as typeof import("../src/secretsStore");

const names = { clientId: "cid", clientSecret: "csec", tokens: "tok" };
const TOKENS = { accessToken: "a", refreshToken: "r", expiresAt: 1 };

function fakeApp() {
	const keychain: Record<string, string> = {};
	const files: Record<string, string> = {};
	const app = {
		secretStorage: { getSecret: (id: string) => keychain[id] ?? null, setSecret: (id: string, v: string) => { keychain[id] = v; } },
		vault: {
			adapter: {
				exists: async (p: string) => p in files,
				read: async (p: string) => files[p],
				write: async (p: string, d: string) => { files[p] = d; },
				remove: async (p: string) => { delete files[p]; },
			},
		},
	};
	return { app: app as any, keychain, files };
}

test("Keychain with tokens in the Keychain keeps all three entries there and no file", async () => {
	const { app, keychain, files } = fakeApp();
	const store = createSecretsStore("os", app, "dir", () => names, "keychain");
	await store.save({ clientId: "id", clientSecret: "sec", tokens: TOKENS });
	assert.equal(keychain.cid, "id");
	assert.equal(keychain.csec, "sec");
	assert.deepEqual(JSON.parse(keychain.tok), TOKENS);
	assert.deepEqual(Object.keys(files), []);
	assert.deepEqual(await store.load(), { clientId: "id", clientSecret: "sec", tokens: TOKENS });
});

test("Keychain with tokens in the file keeps the tokens out of the Keychain and the client out of the file", async () => {
	const { app, keychain, files } = fakeApp();
	const store = createSecretsStore("os", app, "dir", () => names, "file");
	await store.save({ clientId: "id", clientSecret: "sec", tokens: TOKENS });
	assert.equal(keychain.cid, "id");
	assert.equal(keychain.tok, undefined);
	const written = JSON.parse(files["dir/secrets.json"]);
	assert.deepEqual(written.tokens, TOKENS);
	assert.equal(written.clientId, "");
	assert.equal(written.clientSecret, "");
	assert.deepEqual(await store.load(), { clientId: "id", clientSecret: "sec", tokens: TOKENS });
});

test("a second device with the same file and its own Keychain entries reuses the tokens", async () => {
	const desktop = fakeApp();
	await createSecretsStore("os", desktop.app, "dir", () => names, "file").save({ clientId: "id", clientSecret: "sec", tokens: TOKENS });
	const phone = fakeApp();
	phone.files["dir/secrets.json"] = desktop.files["dir/secrets.json"];
	phone.keychain.cid = "id";
	phone.keychain.csec = "sec";
	const loaded = await createSecretsStore("os", phone.app, "dir", () => names, "file").load();
	assert.deepEqual(loaded.tokens, TOKENS);
	assert.equal(loaded.clientId, "id");
});

test("an empty client ID never overwrites a chosen Keychain entry", async () => {
	const { app, keychain } = fakeApp();
	keychain.cid = "chosen";
	await createSecretsStore("os", app, "dir", () => names, "keychain").save({ clientId: "", clientSecret: "", tokens: null });
	assert.equal(keychain.cid, "chosen");
});

test("clearing the Keychain store empties only the tokens entry", async () => {
	const { app, keychain } = fakeApp();
	const store = createSecretsStore("os", app, "dir", () => names, "keychain");
	await store.save({ clientId: "id", clientSecret: "sec", tokens: TOKENS });
	await store.clear();
	assert.equal(keychain.tok, "");
	assert.equal(keychain.cid, "id");
	assert.equal(keychain.csec, "sec");
	assert.equal((await store.load()).tokens, null);
});

test("usesFile tells the plugin which stores share secrets.json", () => {
	const { app } = fakeApp();
	const make = (b: "file" | "os", t: "keychain" | "file") => createSecretsStore(b, app, "dir", () => names, t).usesFile;
	assert.equal(make("file", "keychain"), true);
	assert.equal(make("os", "file"), true);
	assert.equal(make("os", "keychain"), false);
});
