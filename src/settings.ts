import type { ConflictPolicy, DateMapping, ParentAction, PendingSubtaskDecision, SubtaskLinkMode, SyncLogEntry, SyncRecord } from "./sync/model";
import type { SecretsBackend, TokensLocation } from "./secretsStore";
import { DEFAULT_KEYCHAIN_NAMES, KeychainNames } from "./keychainNames";
import type { StatusStyle } from "./status";
import type { RemoteCache } from "./sync/delta";

/** One Google Tasks list as known to the plugin, and the context it maps to. */
export interface ListMapping {
	listId: string;
	listTitle: string;
	/** TaskNotes context (without "@"). Required for the list to sync. */
	context: string;
	enabled: boolean;
	/** False if the list was not returned by Google on the last refresh. */
	present: boolean;
}

/** A Google list to create, and the context it maps to. The title may differ from the context name. */
export interface NewList {
	context: string;
	title: string;
}

/** Overrides for TaskNotes settings; used when TaskNotes' own settings can't be read. */
export interface TaskNotesFallback {
	tasksFolder: string;
	taskTag: string;
	titleField: string;
	statusField: string;
	dueField: string;
	scheduledField: string;
	contextsField: string;
	projectsField: string;
	completedDateField: string;
	dateModifiedField: string;
	dateCreatedField: string;
	priorityField: string;
	defaultStatus: string;
	doneStatus: string;
	completedStatuses: string;
	defaultPriority: string;
	storeTitleInFilename: boolean;
	/** File name for new notes when the title isn't the file name, e.g. "_{{title}}". */
	filenameTemplate: string;
}

export interface PluginSettings {
	autoSync: boolean;
	syncIntervalMinutes: number;
	/** The least time between two Google requests, in milliseconds. 0 means no pause. */
	requestPauseMs: number;
	/** How many mapped lists one sync checks, in turn. 0 means all of them. */
	listsPerSync: number;
	/** Where the next sync starts in the rotation of lists. Saved in sync-state.json. */
	listCursor: number;
	/** "all" reads every task of a list on each sync (Google's default). "changed" asks Google for changes since the last read. */
	fetchMode: "all" | "changed";
	/** With fetchMode "changed", how often a whole list is read again to catch what a change read cannot. 0 means always. */
	fullCheckHours: number;
	/** The tasks remembered per list for fetchMode "changed". Saved in sync-state.json. */
	remoteCache: RemoteCache;
	syncOnStartup: boolean;
	/** Sync shortly after a task note is created, edited, renamed or deleted. */
	syncOnChange: boolean;
	/** Show the last sync time in the status bar. */
	showStatusBar: boolean;
	/** "text" (the time of the last sync), "compact" (a task icon and the letter G) or "icon" (a small icon alone). The last two add a number when something needs attention. */
	statusBarStyle: StatusStyle;
	/** "tasknotes" follows the TaskNotes language (the default), "system" follows the system, or a language code such as "pt". */
	uiLanguage: string;
	/** Hostname of the only computer that syncs automatically; "" means every device. */
	syncHost: string;

	/** Where OAuth credentials and tokens are kept. See secretsStore.ts. */
	secretsBackend: SecretsBackend;
	/** Keychain entry names, used when secretsBackend is "os". Names only, never the secrets. */
	keychainNames: KeychainNames;
	/** With the Keychain: keep the sign-in tokens there (this device) or in secrets.json (syncs, so a phone can use them). */
	tokensLocation: TokensLocation;

	listMappings: ListMapping[];
	/** A sync creates a Google list, named like the context, for each context on a note that has none. Off by default: a typo in a context would create a stray list. */
	createListsAutomatically: boolean;

	/** Read folder, tag, field names and statuses from the installed TaskNotes plugin. */
	useTaskNotesSettings: boolean;
	fallback: TaskNotesFallback;

	/** Frontmatter keys this plugin owns. */
	idProperty: string;
	listIdProperty: string;
	/** Informational only: the task's links from Google (e.g. a Gmail message), written as a list. Never read back or pushed. */
	linksProperty: string;

	/** Which TaskNotes date maps to Google's date. */
	dateMapping: DateMapping;
	syncBody: boolean;
	/** Mirror Google subtasks as projects links: off, Google → Obsidian (only adds links), or both ways (links also set the parent in Google). */
	subtaskLinkMode: SubtaskLinkMode;
	/** Which side wins when both changed since the last sync. */
	conflictPolicy: ConflictPolicy;
	/** Sort each Google list (and each parent's subtasks) by TaskNotes priority, then date. Obsidian owns the order. */
	orderByPriority: boolean;
	/** Heading titles (comma-separated) whose sections are left out of the notes sent to Google, e.g. headings a daily-note plugin adds. */
	excludeHeadings: string;
	/** If set, only this section (first match, any heading level) is sent to Google; the rest of the note stays local-only. Takes priority over excludeHeadings. */
	sectionHeading: string;
	propagateDeletions: boolean;
	/** With propagateDeletions on, what deleting a synced note does to its Google task. */
	remoteDeleteAction: "delete" | "complete";
	/** Link already-completed tasks that have never been synced (both directions). */
	includeCompletedOnLink: boolean;

	/** Completing a parent in Obsidian while it has open subtasks in Google. "google" = Google's own behaviour. */
	parentCompleteAction: ParentAction;
	/** Deleting a parent's note in Obsidian while it has subtasks in Google. */
	parentDeleteAction: Exclude<ParentAction, "hold">;
	/** Moving a parent to another list: its subtasks follow (Google), or move to the top level and stay. */
	parentMoveAction: "google" | "unnest";

	/** Keyed by Google task ID. */
	records: Record<string, SyncRecord>;
	/** Google task IDs the user unlinked; never re-imported. */
	ignoredRemoteIds: string[];
	/** Saved in sync-state.json. */
	pendingSubtaskDecisions: Record<string, PendingSubtaskDecision>;
	/** What recent syncs did; saved in sync-state.json. */
	syncLog: SyncLogEntry[];
}

export const DEFAULT_SETTINGS: PluginSettings = {
	autoSync: true,
	syncIntervalMinutes: 5,
	requestPauseMs: 0,
	listsPerSync: 0,
	listCursor: 0,
	fetchMode: "all",
	fullCheckHours: 24,
	remoteCache: {},
	syncOnStartup: true,
	syncOnChange: true,
	showStatusBar: true,
	statusBarStyle: "text",
	uiLanguage: "tasknotes",
	syncHost: "",

	secretsBackend: "file",
	keychainNames: { ...DEFAULT_KEYCHAIN_NAMES },
	tokensLocation: "keychain",

	listMappings: [],
	createListsAutomatically: false,

	useTaskNotesSettings: true,
	fallback: {
		tasksFolder: "TaskNotes/Tasks",
		taskTag: "task",
		titleField: "title",
		statusField: "status",
		dueField: "due",
		scheduledField: "scheduled",
		contextsField: "contexts",
		projectsField: "projects",
		completedDateField: "completedDate",
		dateModifiedField: "dateModified",
		dateCreatedField: "dateCreated",
		priorityField: "priority",
		defaultStatus: "open",
		doneStatus: "done",
		completedStatuses: "done",
		defaultPriority: "normal",
		storeTitleInFilename: true,
		filenameTemplate: "{{title}}",
	},

	idProperty: "googleTaskId",
	listIdProperty: "googleTaskListId",
	linksProperty: "googleTaskLinks",

	dateMapping: "due-or-scheduled",
	syncBody: true,
	subtaskLinkMode: "fromGoogle",
	conflictPolicy: "newest",
	orderByPriority: false,
	excludeHeadings: "",
	sectionHeading: "",
	propagateDeletions: true,
	remoteDeleteAction: "delete",
	includeCompletedOnLink: false,

	parentCompleteAction: "google",
	parentDeleteAction: "google",
	parentMoveAction: "google",

	records: {},
	ignoredRemoteIds: [],
	pendingSubtaskDecisions: {},
	syncLog: [],
};
