import { normalizePath, Vault } from "obsidian";
import { readJsonObject } from "./safeJson";
import type { ListMapping } from "./settings";
import type { PendingSubtaskDecision, SyncLogEntry, SyncRecord } from "./sync/model";
import type { RemoteCache } from "./sync/delta";

/** Internal sync bookkeeping: what's linked, what's been deliberately unlinked, and the Google lists. */
export interface SyncState {
	/** Keyed by Google task ID. */
	records: Record<string, SyncRecord>;
	/** Google task IDs the user unlinked; never re-imported. */
	ignoredRemoteIds: string[];
	/** "Ask" questions about a parent's subtasks, keyed by the parent's Google task ID. */
	pendingSubtaskDecisions: Record<string, PendingSubtaskDecision>;
	/** Most recent first; only syncs that changed something or failed somewhere. */
	syncLog: SyncLogEntry[];
	/**
	 * The Google lists and the context each maps to. Here and not in data.json: the IDs and names belong to one Google
	 * account, and some people share data.json (a public garden, dotfiles) while this file stays on their machine.
	 */
	listMappings: ListMapping[];
	/** Where the next sync starts when it checks only some of the lists. */
	listCursor: number;
	/** Tasks remembered per list, only while "Read from Google" is "changed". */
	remoteCache: RemoteCache;
}

export const DEFAULT_SYNC_STATE: SyncState = { records: {}, ignoredRemoteIds: [], pendingSubtaskDecisions: {}, syncLog: [], listMappings: [], listCursor: 0, remoteCache: {} };

const FILE_NAME = "sync-state.json";

/**
 * Reads and writes sync-state.json next to data.json (via the vault adapter, the
 * pattern Obsidian's own API docs use for a plugin file that isn't data.json). This
 * keeps the plugin's user-edited configuration separate from its own derived
 * bookkeeping, which grows with every linked task and is never hand-edited.
 */
export class SyncStateStore {
	constructor(private adapter: Vault["adapter"], private pluginDir: string) {}

	private get path(): string {
		return normalizePath(`${this.pluginDir}/${FILE_NAME}`);
	}

	async load(): Promise<SyncState> {
		return readJsonObject(this.adapter, this.path, DEFAULT_SYNC_STATE);
	}

	async save(state: SyncState): Promise<void> {
		await this.adapter.write(this.path, JSON.stringify(state));
	}
}
