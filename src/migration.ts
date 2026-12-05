import type { Secrets } from "./secretsStore";
import type { ListMapping } from "./settings";
import type { SyncState } from "./syncStateStore";

/**
 * Fields that older versions kept in data.json and that now live elsewhere:
 * sync bookkeeping and the Google list mappings in sync-state.json, the OAuth client and tokens in the secrets store.
 * No Obsidian imports, so the tests can run this in plain Node.
 */
export interface LegacyData {
	lastSync?: unknown;
	records?: SyncState["records"];
	listMappings?: ListMapping[];
	ignoredRemoteIds?: string[];
	clientId?: string;
	clientSecret?: string;
	tokens?: Secrets["tokens"];
}

/** Split a loaded data.json into current settings (`rest`) and the legacy fields. Legacy keys never stay in `rest`. */
export function splitLegacyData(data: Record<string, any>): { rest: Record<string, any>; legacy: LegacyData } {
	// `oauthClientId`: a short-lived build kept the client ID in data.json. It is half the credentials, so it is dropped here and never written back.
	// `listsToCreate`: another short-lived build kept a queue of lists to create. It is gone, so it is dropped too.
	const { lastSync, records, ignoredRemoteIds, listMappings, linkSubtasksToParent, clientId, clientSecret, tokens, oauthClientId: _dropped, listsToCreate: _planned, ...rest } = data;
	// The earlier "Link subtasks to their parent" toggle: off carries over as "off", on as the default "fromGoogle".
	if (linkSubtasksToParent === false && rest.subtaskLinkMode === undefined) rest.subtaskLinkMode = "off";
	return { rest, legacy: { lastSync, records, ignoredRemoteIds, listMappings, clientId, clientSecret, tokens } };
}

/**
 * Take the legacy records and ignored IDs only when sync-state.json has none, and the legacy list
 * mappings only when it has none, so newer state is never overwritten. The log and pending decisions stay.
 */
export function mergeLegacyState(state: SyncState, legacy: LegacyData): { state: SyncState; migrated: boolean } {
	const isEmpty = Object.keys(state.records).length === 0 && state.ignoredRemoteIds.length === 0;
	const takeRecords = isEmpty && !!(legacy.records || legacy.ignoredRemoteIds);
	const takeLists = state.listMappings.length === 0 && (legacy.listMappings?.length ?? 0) > 0;
	if (!takeRecords && !takeLists) return { state, migrated: false };
	return {
		state: {
			...state,
			...(takeRecords ? { records: legacy.records ?? {}, ignoredRemoteIds: legacy.ignoredRemoteIds ?? [] } : {}),
			...(takeLists ? { listMappings: legacy.listMappings } : {}),
		},
		migrated: true,
	};
}

/** Take the legacy sign-in only when the secrets store holds nothing, so a newer sign-in is never overwritten. */
export function mergeLegacySecrets(secrets: Secrets, legacy: LegacyData): { secrets: Secrets; migrated: boolean } {
	const isEmpty = !secrets.clientId && !secrets.clientSecret && !secrets.tokens;
	if (!isEmpty || !(legacy.clientId || legacy.clientSecret || legacy.tokens)) return { secrets, migrated: false };
	return { secrets: { clientId: legacy.clientId ?? "", clientSecret: legacy.clientSecret ?? "", tokens: legacy.tokens ?? null }, migrated: true };
}
