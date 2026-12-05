# Architecture

This document explains how the plugin is put together and why. For user-facing behaviour, see the [README](../README.md).

## Layout

```
src/
  main.ts              Plugin entry: commands, ribbon, status bar, timer, token refresh, sync lock
  settings.ts          Settings types and defaults (persisted to data.json)
  settingsTab.ts       Settings UI: account, sync, list ↔ context mapping, behaviour, TaskNotes, advanced
  syncStateStore.ts    Reads and writes sync-state.json (records, ignored IDs, pending subtask questions, sync log, list mappings)
  secretsStore.ts      Stores the OAuth client and tokens: a file, or Obsidian's secret storage
  migration.ts         Pure logic: moves the fields that older versions kept in data.json to the two stores above
  safeJson.ts          Pure logic: reads a JSON file, and backs it up if it is damaged
  i18n/                Messages: index.ts (t), resolve.ts (which language), locales/en.ts (source), locales/pt.ts
  status.ts            Pure logic: what the status bar and its tooltip show (state, icon, text, attention count)
  syncLogModal.ts      The "Show sync log" window
  subtaskDecisionModal.ts  The "Ask me" window for completing or deleting a parent with open subtasks
  util.ts              Small shared helpers
  google/
    auth.ts            OAuth 2.0 (authorization code + PKCE, loopback redirect), refresh, revoke
    tasksApi.ts        Thin Google Tasks REST v1 client built on Obsidian's requestUrl
  tasknotes/
    config.ts          Resolves TaskNotes conventions (folder, tag, field names, statuses)
    repository.ts      Reads and writes task notes (frontmatter + body)
  sync/
    model.ts           Pure logic: field normalisation, fingerprints, conflict resolution, status marker, filenames
    lists.ts           Pure logic: merging fetched lists into mappings, validating mappings, planning which lists to create
    engine.ts          Orchestrates one sync run
tests/
  model.test.ts        Unit tests for the pure modules (node:test via tsx)
it/
  sync.it.ts           Integration test: the real engine against throwaway Google lists, with an in-memory vault
  obsidian-shim.ts     The little of the obsidian module the engine needs to run in Node
scripts/
  package.mjs          Copies build output to dist/<id>/ and zips it
  version-bump.mjs     Keeps manifest.json / versions.json in step with `npm version`
  publish.mjs          Tags, creates the GitHub release, optionally opens the community-plugin PR
  tngt-lists.mjs       Command-line helper: creates and maps Google lists through the Obsidian CLI (see AUTOMATION.md)
```

`sync/model.ts` and `sync/lists.ts` import nothing from Obsidian, so they can be unit tested in plain Node. Everything that touches the vault or the network sits behind `TaskNoteRepository` and `TasksApi`.

## Data model

### Identity

A linked pair is identified by the **Google task ID**, which is stored in the note's frontmatter:

```yaml
googleTaskId: <task id>
googleTaskListId: <list id>
```

(Both key names are configurable.) Frontmatter is used, not file paths, for two reasons:

- Obsidian renames and moves keep frontmatter, so local renames don't break the link.
- Google task IDs are stable across title edits, so remote renames don't break it either.

With a title-in-filename setup (the TaskNotes default), a remote rename results in a file rename through `FileManager.renameFile`, which also updates links to the note.

### Sync records

`settings.records` maps each Google task ID to a `SyncRecord`:

```ts
{ googleTaskId, listId, path, fingerprint, parent? }
```

`fingerprint` is a hash of the normalised `SyncFields` (`title`, `status`, `date`, `notes`, `context`) as they were after the last successful sync. It is a three-way-merge base without storing full copies. The engine compares each side's current fingerprint with it to tell which side changed. `path` is informational only. `parent` is the Google parent as of the last sync. It's only kept while **Subtask links** is "Both ways", and it stays out of the fingerprint, so moving or nesting a task never counts as an edit.

Records, the ignored IDs below, pending subtask questions, the sync log and the list mappings are saved in `sync-state.json`, apart from the settings in `data.json`. The list mappings hold the IDs and names of Google lists, so they stay out of `data.json`, which some people share. That keeps bookkeeping the user never edits out of the file they do, and `main.ts` writes a file only when its content changed, because each write wakes every device syncing the vault.

`settings.ignoredRemoteIds` holds Google tasks whose local note was deleted while **Propagate deletions** was off, or while deleting a note was set to complete the Google task. They are never re-imported.

### Status mapping

Google Tasks has two states. TaskNotes has user-defined statuses, each flagged completed or not. The mapping is:

- A completed TaskNotes status ↔ Google `completed`.
- The default open status ↔ Google `needsAction` with no marker.
- Any other open status (for example `in-progress`) ↔ `needsAction`, plus a line at the end of the Google notes:

  ```
  [tasknotes: status=in-progress]
  ```

On the way in, `decodeGoogleNotes` strips the marker from the free text. `statusFromGoogle` then combines it with Google's status. If the user completes or reopens the task in Google, that wins over a marker that disagrees. This keeps the Google app authoritative for the one thing it can express.

The marker is in the notes rather than a hidden field because Google Tasks has no custom fields. The notes are also the only field users see, so the marker shows the status to them as well.

### Contexts and lists

`ListMapping` entries (`listId`, `listTitle`, `context`, `enabled`, `present`) are the single source of truth for which lists sync. `mergeLists` is called on every sync and on "Refresh". It adds new lists as disabled and unmapped, refreshes titles, and marks vanished lists `present: false` instead of dropping them, so a temporarily missing list doesn't lose its mapping. `activeMappings` filters to enabled, present and mapped lists, and refuses to run if two lists share a context. That makes the mapping a bijection between synced lists and their contexts.

A Google task lives in exactly one list, but a note can have several mapped contexts. The first mapped context in the note's `contexts` array decides the list (`pickMappedContext`). The others are just contexts as far as Google is concerned.

On a pull, the repository only touches `contexts` if the task changed lists. `moveContext(existing, previous, next)` swaps the old list's context (`previous`, the note's list-deciding context before the pull) for the new one, in the same position. It keeps every other context, mapped or not, and returns the array unchanged, so it isn't rewritten, when `previous === next`. When the note has no mapped context (`previous === null`), membership is left alone. Earlier versions rewrote `contexts` on every pull and dropped all mapped contexts but one, so editing a task in Google silently removed the extra contexts.

## A sync run (`SyncEngine.run`)

1. **Resolve config.** `resolveConfig` reads TaskNotes' live settings object (`app.plugins.plugins.tasknotes.settings`) for the tasks folder, identification (tag or property), field mapping, default status and completed statuses. If TaskNotes isn't loaded, or the user opted out, it uses the fallback values from our settings. Only read-only access is used, so TaskNotes version changes degrade gracefully to the fallbacks.
2. **Refresh lists** and compute the active mappings.
3. **Snapshot remote.** Fetch every task in every active list with `showCompleted`, `showHidden` and `showDeleted`. Deleted tasks are needed to tell "deleted in Google" apart from "never seen".
4. **Snapshot local.** Scan markdown files whose cached frontmatter identifies them as tasks. If two notes carry the same Google ID (a copied note), the second one is treated as unlinked.
5. **Linked notes.** For each local note with an ID in an active list:
   - Remote present: `resolve()` returns `none`, `push` or `pull`. When both sides changed, the conflict policy decides (by default the more recently modified side). A push of a context change calls `tasks.move` with `destinationTasklist`. If that is rejected, it falls back to insert + delete, relinks under the new ID, and logs a warning, because Gmail links don't survive. Before completing or moving a parent, the parent settings can hold the change back, ask, or move its subtasks to the top level first.
   - Remote deleted, or missing although we have a record: queue a local deletion.
   - Remote missing and no record: a stale ID, for example from a restored backup. Treat the note as unlinked.
   - **Parent links** (only with "Both ways"): once every task's list is settled, `syncParent` mirrors the first valid `projects` link to a synced task in the same list as the Google parent. A change on one side flows to the other, and Google's nesting is adopted the first time a task is seen. Google allows one level, so a link that can't be represented stays Obsidian-only.
6. **Unlinked notes** with a mapped context: create the Google task, then write the ID into the note.
7. **Unlinked remote tasks**: if we have a record, the note was deleted locally, so queue a remote deletion. Otherwise create a note in the tasks folder. Top-level tasks go first, because Google can list a subtask before its parent, and the subtask's note links to the parent's. Completed tasks are skipped unless "Include completed tasks when linking" is on.
8. **Deletions.** Deletions are planned and applied after everything else, so a safety check can veto them as a batch: more than 5 deletions, and more than half of all linked tasks, aborts them with an error. Local deletions use `FileManager.trashFile`, which respects the user's trash preference. A remote deletion either deletes the Google task or, if so set, completes it. Google deletes a deleted parent's subtasks too, so the parent settings apply here as well.
9. **Order** (only if **Order tasks in Google by priority** is on): each list, and each parent's subtasks, are sorted by the note's TaskNotes priority weight, then date. `orderMoves` finds the fewest moves, keeping the longest run already in order, and moving a task doesn't change what the next sync compares.
10. **Clean up** records for tasks gone from both sides, `main.ts` then records the sync time in this device's local storage (not `data.json`) and saves settings only if the run changed them.

Each run records what it did as readable lines, which `main.ts` adds to the sync log in `sync-state.json`. A run that changed nothing adds nothing.

Each per-task step runs inside `guard()`, so one failing task is reported and doesn't abort the run.

### Change detection details

- Fingerprints are computed from normalised values: trimmed title, date-only date, notes with normalised line endings, and context without `@`. Cosmetic differences such as a TaskNotes datetime versus a Google date-only date don't cause ping-pong.
- After a push, the record stores the local fingerprint. After a pull, it stores the remote one. Since both sides are then equal, the next run sees `none`.
- The local modification time is the later of the file `mtime` and the `dateModified` frontmatter. The remote time is Google's `updated`. These are only consulted when both sides changed.

### Scheduling and concurrency

- `main.ts` holds a single `syncing` flag. Overlapping timer, command and startup triggers are dropped, not queued.
- **Sync on change.** `main.ts` listens to `metadataCache` `changed` and vault `rename`/`delete` events. A note counts if it's a task note, or if a sync record points at its path (so deletions and un-tagging are noticed). Events are debounced for 3 seconds. A change during a running sync sets a flag, and one more sync runs afterwards.
- **Ignoring our own writes.** `TaskNoteRepository.touched` collects every path the sync writes. Events for those paths are ignored while the sync runs and for 5 seconds after it, because Obsidian reports metadata changes asynchronously. Without this, every sync that wrote something would trigger another one. It would converge, but waste API calls.
- Startup sync waits for the metadata cache's `resolved` event, bounded at 10 seconds. An unindexed vault would otherwise look like "all notes deleted". The deletion guard is the second line of defence.
- The interval is a `window.setInterval`, registered with the plugin so Obsidian clears it on unload. It is restarted whenever its settings change.

## Authentication

`google/auth.ts` implements Google's [installed-app flow](https://developers.google.com/identity/protocols/oauth2/native-app):

1. Start a Node `http` server on `127.0.0.1` on a random port (desktop only).
2. Open the consent URL with PKCE (`S256`), `access_type=offline` and `prompt=consent`, so a refresh token is always issued.
3. Receive the code on the loopback redirect, check `state`, and exchange the code plus verifier for tokens.

The OAuth client and tokens live in the secrets store, not in `data.json`. That is `secrets.json` next to `data.json`, or three named entries in Obsidian's Keychain, which belong to one vault on one device. With the Keychain, `keychainNames` in `data.json` holds the entry names, never the secrets. The client ID stays out of `data.json` too, because `data.json` is easy to share by mistake. The `tokensLocation` setting can put the tokens in `secrets.json` instead (`HybridSecretsStore`), so a phone can reuse the desktop sign-in. `usesFile` marks the stores that share `secrets.json`, and `main.ts` skips clearing the old store when the new one uses the same file. The plugin writes the tokens entry with `setSecret`. Obsidian's guide documents only the user-created flow (`SecretComponent`), so this use is public API but undocumented. Without `app.secretStorage` (Obsidian before 1.11.4), `makeSecretsStore` falls back to the file. `getAccessToken()` refreshes them about 60 seconds before expiry and persists any rotated refresh token. Parallel API calls share one refresh. The token set also records `issuedAt`, the time of the sign-in. If Google answers a refresh with `invalid_grant`, the sign-in ended and refreshing again can never work. `refresh()` then throws `SignInEndedError`, with a message that names the likely cause (`authErrors.ts`). `main.ts` shows that message once, pauses the automatic syncs until the user signs in again, and shows "sign in needed" in the status bar. All HTTP goes through Obsidian's `requestUrl`, which avoids CORS and works on mobile. That is why only the initial sign-in needs the desktop app.

**Creating lists.** `checkNewList` (`lists.ts`) checks a new list: it refuses a context that already maps to a list and a title that Google already has. `SyncEngine.createList` creates one list and maps it to its context. The settings screen and the plugin's `createList` call it. A sync creates lists only if `createListsAutomatically` is on. `planListCreations` then picks one list per context on a note that no list maps to, named like the context, at most `MAX_LISTS_PER_SYNC` (3). It never creates a list whose title Google already has, because that would duplicate it. The plugin never deletes or renames lists. `changeMapping` changes the context or the sync switch of an existing list. The plugin's public functions (`createList`, `mapList`, `getLists`, `runSync`) are for scripts. `docs/AUTOMATION.md` describes them. A script must not edit `data.json` while Obsidian runs, because the plugin writes its settings from memory.

**Migration.** `loadSettings` calls `splitLegacyData`, `mergeLegacyState` and `mergeLegacySecrets` (`migration.ts`). They take the legacy `records`, `ignoredRemoteIds`, `listMappings`, `clientId`, `clientSecret` and `tokens` from `data.json` only when the target store is empty, so newer data is never overwritten. The legacy keys never stay in the settings object. `main.ts` writes `secrets.json` first. Then `saveSettings` writes `sync-state.json` before `data.json`. If the process stops between those writes, the records are already saved, and the next load ignores the stale copy in `data.json`.

**Damaged files.** Both stores read through `readJsonObject` (`safeJson.ts`). A missing file gives the defaults. A file that is not a JSON object is copied to `<name>.corrupt-<time>` first. Then the store uses the defaults. The next save then cannot destroy the only copy. A file that exists but cannot be read throws, and the plugin does not start. Each result is a deep copy of the defaults, so callers cannot change the defaults by accident.

Users bring their own OAuth client. A shared client ID would need Google's verification for the Tasks scope, and would share quota across every user.

## Testing

Unit tests cover the pure modules (`sync/model.ts`, `sync/lists.ts`, the sync-state split and the auth helpers). They run in plain Node and need no Google account:

```bash
npm test                  # tsx --test tests/*.test.ts
npm run build             # type-check, then the production bundle
```

The integration test (`it/sync.it.ts`) runs the real `SyncEngine` against real Google Tasks, with an in-memory vault from `it/obsidian-shim.ts`. It is not part of `npm test`, because it needs a signed-in account:

```bash
npm run test:integration -- <path to secrets.json> [name filter]
```

- The file must hold `clientId`, `clientSecret` and `tokens.refreshToken`. That is the plugin's `secrets.json`, or an older `data.json` that still holds them. The test never prints them.
- It creates two lists named `zz-tasknotes-it-…` and deletes them at the end. It maps only those lists, so your own lists stay untouched.
- A name filter runs only the scenarios whose name contains the text.
- Two scenarios (**Auth**) call only the token endpoint.
- Not covered by any test: the settings screen, the notice and pause after a sign-in ends, and anything that needs a running Obsidian.

## Known limitations

- Google has one level of subtasks, and keeps a parent and its subtasks in one list. TaskNotes models subtasks through `projects` links, and the plugin maps the two (see **Subtask links** in the README). A link Google can't represent stays Obsidian-only.
- Google's API can't write a task's `links` (it returns 200 and drops them), so a Gmail link can't be created from Obsidian, only kept.
- Recurrence, priority, reminders and time tracking aren't synced. Priority only decides the optional ordering. Google Tasks has no equivalents in its public API.
- Each run fetches every active list in full. That's simple and correct, and fine for the hundreds-of-tasks scale the API is designed for. An `updatedMin`-based incremental fetch would be the next optimisation.
- Google's API has one date per task (`due`, documented as the scheduled date, not a deadline), and it is date-only. The deadline in Google's own apps isn't in the API. `dateMapping` picks which TaskNotes date maps to it (`effectiveDate` / `dateTargets` in `model.ts`). A time set in TaskNotes is kept locally as long as the date doesn't change.
