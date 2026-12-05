import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeLegacySecrets, mergeLegacyState, splitLegacyData } from "../src/migration";
import type { Secrets } from "../src/secretsStore";
import type { SyncState } from "../src/syncStateStore";

const emptyState = (): SyncState => ({ records: {}, ignoredRemoteIds: [], pendingSubtaskDecisions: {}, syncLog: [], listMappings: [], listCursor: 0, remoteCache: {} });
const emptySecrets = (): Secrets => ({ clientId: "", clientSecret: "", tokens: null });

/** A data.json as upstream 0.2.1 wrote it: settings, sign-in and sync bookkeeping all in one file. */
function upstream021(): Record<string, any> {
	return {
		clientId: "id.apps.googleusercontent.com",
		clientSecret: "GOCSPX-secret",
		tokens: { accessToken: "ya29.a", refreshToken: "1//r", expiresAt: 1_700_000_000_000 },
		autoSync: true,
		syncIntervalMinutes: 10,
		listMappings: [{ listId: "L1", listTitle: "Work", context: "work", enabled: true, present: true }],
		useTaskNotesSettings: true,
		idProperty: "googleTaskId",
		propagateDeletions: false,
		lastSync: 1_700_000_500_000,
		records: { T1: { googleTaskId: "T1", listId: "L1", path: "Tasks/a.md", fingerprint: "abc" } },
		ignoredRemoteIds: ["T9"],
	};
}

test("an upstream 0.2.1 data.json moves its sign-in and records out, and keeps every setting", () => {
	const { rest, legacy } = splitLegacyData(upstream021());
	for (const key of ["clientId", "clientSecret", "tokens", "records", "ignoredRemoteIds", "lastSync", "listMappings"]) {
		assert.ok(!(key in rest), `${key} must not stay in the settings`);
	}
	assert.equal(rest.syncIntervalMinutes, 10);
	assert.equal(rest.propagateDeletions, false);

	const s = mergeLegacyState(emptyState(), legacy);
	assert.equal(s.migrated, true);
	assert.deepEqual(s.state.records, upstream021().records);
	assert.deepEqual(s.state.ignoredRemoteIds, ["T9"]);
	assert.deepEqual(s.state.listMappings, upstream021().listMappings, "the list names and IDs move to sync-state.json");

	const k = mergeLegacySecrets(emptySecrets(), legacy);
	assert.equal(k.migrated, true);
	assert.equal(k.secrets.clientId, "id.apps.googleusercontent.com");
	assert.equal(k.secrets.clientSecret, "GOCSPX-secret");
	assert.deepEqual(k.secrets.tokens, upstream021().tokens);
	assert.equal(legacy.lastSync, 1_700_000_500_000);
});

test("a fresh install migrates nothing", () => {
	const { rest, legacy } = splitLegacyData({});
	assert.deepEqual(rest, {});
	assert.equal(mergeLegacyState(emptyState(), legacy).migrated, false);
	assert.equal(mergeLegacySecrets(emptySecrets(), legacy).migrated, false);
});

test("an install that has not signed in yet keeps its empty sign-in and still migrates its records", () => {
	const data = upstream021();
	delete data.clientId; delete data.clientSecret; delete data.tokens;
	const { legacy } = splitLegacyData(data);
	assert.equal(mergeLegacySecrets(emptySecrets(), legacy).migrated, false);
	assert.equal(mergeLegacyState(emptyState(), legacy).migrated, true);
});

test("running the migration again changes nothing", () => {
	const first = splitLegacyData(upstream021());
	const state = mergeLegacyState(emptyState(), first.legacy).state;
	const secrets = mergeLegacySecrets(emptySecrets(), first.legacy).secrets;
	// The rewritten data.json no longer has the legacy keys.
	const again = splitLegacyData(first.rest);
	assert.equal(mergeLegacyState(state, again.legacy).migrated, false);
	assert.equal(mergeLegacySecrets(secrets, again.legacy).migrated, false);
});

test("newer state and a newer sign-in are never overwritten by stale legacy fields", () => {
	// Another device on the old version saved its old fields back into data.json.
	const { legacy } = splitLegacyData(upstream021());
	const newerState: SyncState = { ...emptyState(), records: { T2: { googleTaskId: "T2", listId: "L1", path: "b.md", fingerprint: "new" } }, listMappings: [{ listId: "L2", listTitle: "New", context: "new", enabled: true, present: true }] };
	const newerSecrets: Secrets = { clientId: "new-id", clientSecret: "new-secret", tokens: null };
	const s = mergeLegacyState(newerState, legacy);
	const k = mergeLegacySecrets(newerSecrets, legacy);
	assert.equal(s.migrated, false);
	assert.deepEqual(Object.keys(s.state.records), ["T2"]);
	assert.deepEqual(s.state.listMappings.map((m) => m.listId), ["L2"]);
	assert.equal(k.migrated, false);
	assert.equal(k.secrets.clientId, "new-id");
});

test("migrating records keeps the sync log and pending decisions already in sync-state.json", () => {
	const { legacy } = splitLegacyData(upstream021());
	const state: SyncState = {
		...emptyState(),
		syncLog: [{ time: 1, trigger: "manual", changes: [], errors: [] } as any],
		pendingSubtaskDecisions: { P1: { kind: "complete" } as any },
	};
	const s = mergeLegacyState(state, legacy);
	assert.equal(s.migrated, true);
	assert.equal(s.state.syncLog.length, 1);
	assert.deepEqual(Object.keys(s.state.pendingSubtaskDecisions), ["P1"]);
	assert.deepEqual(Object.keys(s.state.records), ["T1"]);
});

test("the old 'link subtasks to parent' toggle: off becomes 'off', on and unset use the default, an explicit mode wins", () => {
	assert.equal(splitLegacyData({ linkSubtasksToParent: false }).rest.subtaskLinkMode, "off");
	assert.equal(splitLegacyData({ linkSubtasksToParent: true }).rest.subtaskLinkMode, undefined);
	assert.equal(splitLegacyData({}).rest.subtaskLinkMode, undefined);
	assert.equal(splitLegacyData({ linkSubtasksToParent: false, subtaskLinkMode: "both" }).rest.subtaskLinkMode, "both");
	assert.ok(!("linkSubtasksToParent" in splitLegacyData({ linkSubtasksToParent: true }).rest));
});

test("a client ID or a list queue that an earlier build kept in data.json is dropped, never kept in the settings", () => {
	const { rest } = splitLegacyData({ oauthClientId: "id.apps.googleusercontent.com", listsToCreate: [{ context: "a", title: "A" }], autoSync: true });
	assert.ok(!("oauthClientId" in rest));
	assert.ok(!("listsToCreate" in rest), "the queue of lists to create from another short-lived build is dropped too");
	assert.equal(rest.autoSync, true);
});

test("list mappings migrate on their own, and never replace the mappings already in sync-state.json", () => {
	const { legacy } = splitLegacyData({ listMappings: [{ listId: "L1", listTitle: "Work", context: "work", enabled: true, present: true }] });
	const moved = mergeLegacyState(emptyState(), legacy);
	assert.equal(moved.migrated, true);
	assert.deepEqual(moved.state.listMappings.map((m) => m.listId), ["L1"]);
	assert.deepEqual(moved.state.records, {});
	const kept = mergeLegacyState({ ...emptyState(), listMappings: [{ listId: "L9", listTitle: "X", context: "x", enabled: false, present: true }] }, legacy);
	assert.equal(kept.migrated, false);
	assert.deepEqual(kept.state.listMappings.map((m) => m.listId), ["L9"]);
	assert.equal(mergeLegacyState(emptyState(), splitLegacyData({ listMappings: [] }).legacy).migrated, false);
});

test("empty legacy records still migrate, so data.json stops holding them", () => {
	const { legacy } = splitLegacyData({ records: {}, ignoredRemoteIds: [] });
	assert.equal(mergeLegacyState(emptyState(), legacy).migrated, true);
});
