import { test } from "node:test";
import assert from "node:assert/strict";
import { AVAILABLE_LOCALES, setLocale, t, tCount, tEn } from "../src/i18n";
import { en } from "../src/i18n/locales/en";
import { pt } from "../src/i18n/locales/pt";
import { normalizeLocale, resolveLocale, systemLocale } from "../src/i18n/resolve";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("every language has the same keys as English, and the same {placeholders}", () => {
	for (const [name, catalogue] of Object.entries({ pt })) {
		assert.deepEqual(Object.keys(catalogue).sort(), Object.keys(en).sort(), `${name} keys`);
		for (const key of Object.keys(en) as (keyof typeof en)[]) {
			assert.deepEqual(placeholders(catalogue[key]), placeholders(en[key]), `${name}: ${key}`);
		}
	}
});

test("a counted message has both its forms, in every language", () => {
	for (const catalogue of [en, pt] as Record<string, string>[]) {
		for (const key of Object.keys(catalogue).filter((k) => k.endsWith(".one"))) {
			assert.ok(`${key.slice(0, -4)}.other` in catalogue, `${key} needs a .other`);
		}
	}
});

test("t fills {name}, falls back to English, and tEn ignores the language", () => {
	setLocale("pt");
	assert.equal(t("menu.syncNow"), "Sincronizar agora");
	assert.equal(tEn("menu.syncNow"), "Sync now");
	assert.equal(tCount("status.minutes", 1), "1 minuto");
	assert.equal(tCount("status.minutes", 5), "5 minutos");
	setLocale("de"); // not shipped
	assert.equal(t("menu.syncNow"), "Sync now");
	setLocale("en");
	assert.equal(t("status.line.failed", { error: "offline" }), "The last sync failed: offline");
});

test("language codes follow TaskNotes: pt-BR and pt_BR are pt, and an unknown language is English", () => {
	assert.equal(normalizeLocale("pt-BR"), "pt");
	assert.equal(normalizeLocale("pt_BR"), "pt");
	assert.deepEqual(AVAILABLE_LOCALES.sort(), ["en", "pt"]);
	assert.equal(resolveLocale("de", undefined, [], AVAILABLE_LOCALES), "en");
});

test("the default follows TaskNotes, then the system, then English", () => {
	const langs = ["pt-BR", "en-US"];
	assert.equal(resolveLocale("tasknotes", "pt", langs, AVAILABLE_LOCALES), "pt");
	assert.equal(resolveLocale("tasknotes", "en", langs, AVAILABLE_LOCALES), "en", "TaskNotes in English wins over a Portuguese system");
	assert.equal(resolveLocale("tasknotes", "system", langs, AVAILABLE_LOCALES), "pt", "TaskNotes on its own system choice");
	assert.equal(resolveLocale("tasknotes", undefined, langs, AVAILABLE_LOCALES), "pt", "TaskNotes missing: the system");
	assert.equal(resolveLocale("tasknotes", "ja", langs, AVAILABLE_LOCALES), "en", "a language this plugin does not ship");
});

test("an explicit choice wins, and system skips languages that are not shipped", () => {
	assert.equal(resolveLocale("en", "pt", ["pt-BR"], AVAILABLE_LOCALES), "en");
	assert.equal(resolveLocale("pt", "en", ["en-US"], AVAILABLE_LOCALES), "pt");
	assert.equal(resolveLocale("system", "pt", ["ja-JP", "pt-BR"], AVAILABLE_LOCALES), "pt");
	assert.equal(systemLocale(["ja-JP", undefined], AVAILABLE_LOCALES), "en");
});
