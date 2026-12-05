import { test } from "node:test";
import assert from "node:assert/strict";
import { changeMapping, checkNewList, MAX_LISTS_PER_SYNC, planListCreations } from "../src/sync/lists";
import type { ListMapping } from "../src/settings";

const map = (listTitle: string, context = "", enabled = true, present = true): ListMapping => ({ listId: "id-" + listTitle, listTitle, context, enabled, present });

// ---- planListCreations: what an automatic sync creates

test("a context on a note with no list gets a list named like the context", () => {
	assert.deepEqual(planListCreations(["@home"], [], 3).create, [{ context: "home", title: "home" }]);
});

test("a context that already maps to a list gets none", () => {
	assert.deepEqual(planListCreations(["work"], [map("Work", "work")], 3).create, []);
});

test("a context named like an unmapped Google list gets none, and the log says why", () => {
	const plan = planListCreations(["errands"], [map("Errands")], 3);
	assert.deepEqual(plan.create, []);
	assert.match(plan.notes[0], /already exists/);
});

test("contexts are created in name order, once each, and at most the limit", () => {
	const plan = planListCreations(["zeta", "beta", "@beta", "alpha", "gamma"], [], MAX_LISTS_PER_SYNC);
	assert.deepEqual(plan.create.map((p) => p.context), ["alpha", "beta", "gamma"]);
	assert.match(plan.notes[0], /1 more list/);
});

test("a blank context creates nothing", () => {
	assert.deepEqual(planListCreations(["", "  ", "@"], [], 3).create, []);
});

// ---- checkNewList: the Create a list row and createList()

test("a new list can have another title than its context", () => {
	const r = checkNewList([], "work", "Trabalho");
	assert.equal(r.ok, true);
	assert.deepEqual(r.list, { context: "work", title: "Trabalho" });
});

test("a blank title uses the context name, and a leading @ is dropped", () => {
	assert.deepEqual(checkNewList([], "@home", "  ").list, { context: "home", title: "home" });
});

test("a new list needs a context", () => {
	assert.equal(checkNewList([], " ", "Trabalho").ok, false);
});

test("a context that already maps to a list is refused", () => {
	const r = checkNewList([map("Work", "work")], "work", "Another");
	assert.equal(r.ok, false);
	assert.match(r.message, /already maps to the list "Work"/);
});

test("a title that Google already has is refused, in any case", () => {
	const r = checkNewList([map("Trabalho")], "work", "trabalho");
	assert.equal(r.ok, false);
	assert.match(r.message, /already exists/);
});

test("a list that no longer exists in Google does not block its title or context", () => {
	assert.equal(checkNewList([map("Work", "work", true, false)], "work", "Work").ok, true);
});

// ---- changeMapping: mapList() for a script

test("mapList sets the context and turns the sync on, found by title in any case", () => {
	const r = changeMapping([map("Trabalho")], { title: "trabalho", context: "@work", enabled: true });
	assert.equal(r.ok, true);
	assert.deepEqual(r.mappings.map((m) => [m.context, m.enabled]), [["work", true]]);
});

test("mapList finds a list by id, and can turn the sync off alone", () => {
	const r = changeMapping([map("Work", "work", true)], { id: "id-Work", enabled: false });
	assert.equal(r.ok, true);
	assert.equal(r.mappings[0].enabled, false);
	assert.equal(r.mappings[0].context, "work");
});

test("mapList refuses what the settings screen shows as a problem", () => {
	const lists = [map("A", "x"), map("B"), map("Gone", "g", false, false)];
	assert.match(changeMapping(lists, { title: "B", enabled: true }).message, /needs a context/);
	assert.match(changeMapping(lists, { title: "B", context: "x", enabled: true }).message, /already used by the list "A"/);
	assert.match(changeMapping(lists, { title: "Gone", enabled: true }).message, /no longer exists/);
	assert.match(changeMapping(lists, { title: "Nope", enabled: false }).message, /No list matches/);
	assert.match(changeMapping(lists, { title: "B" }).message, /context, enabled, or both/);
	assert.match(changeMapping(lists, { context: "q" }).message, /id or title/);
});

test("mapList asks for the id when two lists share a title", () => {
	const twin = (id: string): ListMapping => ({ ...map("Same"), listId: id });
	assert.match(changeMapping([twin("1"), twin("2")], { title: "same", context: "c" }).message, /Use the id/);
	assert.equal(changeMapping([twin("1"), twin("2")], { id: "2", context: "c" }).ok, true);
});

test("mapList never changes the lists it was given", () => {
	const lists = [map("A")];
	changeMapping(lists, { title: "A", context: "x", enabled: true });
	assert.equal(lists[0].context, "");
});
