import { test } from "node:test";
import assert from "node:assert/strict";
import { freeSecretId, toSecretId } from "../src/keychainNames";

test("toSecretId keeps only lowercase letters, digits and single dashes", () => {
	assert.equal(toSecretId("Work Account #2"), "work-account-2");
	assert.equal(toSecretId("  --a__b--  "), "a-b");
	assert.equal(toSecretId("ok-name-1"), "ok-name-1");
	assert.equal(toSecretId("***"), "");
});

test("freeSecretId takes an empty entry or one that already holds the same value", () => {
	const store: Record<string, string> = {};
	const read = (id: string) => store[id] ?? null;
	assert.equal(freeSecretId("tok", "A", read), "tok");
	store["tok"] = "A";
	assert.equal(freeSecretId("tok", "A", read), "tok", "same value: reuse");
	assert.equal(freeSecretId("tok", "B", read), "tok-2", "another sign-in lives there: do not overwrite");
	store["tok-2"] = "C";
	assert.equal(freeSecretId("tok", "B", read), "tok-3");
	store["tok-3"] = "";
	assert.equal(freeSecretId("tok", "B", read), "tok-3", "an empty entry counts as free");
});
