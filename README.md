# TaskNotes Google Tasks Sync

An [Obsidian](https://obsidian.md) plugin that keeps [TaskNotes](https://github.com/callumalpass/tasknotes) tasks and [Google Tasks](https://tasks.google.com) in sync, in both directions.

- Each Google Tasks list maps to one TaskNotes **context** (and each context to one list).
- New tasks on either side show up on the other side.
- Titles, status, dates and note bodies sync both ways. Renaming a task on either side doesn't break the link.
- Google Tasks only knows "needs action" and "completed". The plugin stores other TaskNotes statuses, such as `in-progress`, in a small marker line at the end of the Google task's notes.
- Sync runs on demand, on startup, every 5 minutes by default, and a few seconds after you change a task note.

## Quick start

1. Install the plugin and enable it ([Installation](#installation)).
2. Create a Google OAuth client and sign in ([Setting up Google access](#setting-up-google-access)). This takes about 5 minutes.
3. Map each Google list to a TaskNotes context and turn it on ([Mapping lists to contexts](#mapping-lists-to-contexts)).
4. Click **Sync now**. Change anything else only when you need to ([Settings reference](#settings-reference)).

## Requirements

- Obsidian 1.5 or later.
- The TaskNotes plugin. It isn't strictly required, but this plugin reads TaskNotes' settings to find your tasks.
- A Google account, plus a Google Cloud OAuth client that you create yourself. It's free. See below.
- The **desktop** app for the one-time sign-in. After that, syncing also works on mobile if the vault, with the plugin's `secrets.json`, syncs between devices. See **Secrets storage** below.

## Installation

### From Community Plugins (once published)

1. Open **Settings → Community plugins → Browse**.
2. Search for **TaskNotes Google Tasks Sync**, then install and enable it.

### Manually

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](../../releases/latest). You can also run `npm run package` and use `dist/tasknotes-google-tasks/`.
2. Copy them into `<your vault>/.obsidian/plugins/tasknotes-google-tasks/`.
3. Reload Obsidian, then enable the plugin under **Settings → Community plugins**.

### With BRAT

Add this repository's URL in [BRAT](https://github.com/TfTHacker/obsidian42-brat) to get pre-release builds.

## Setting up Google access

Google requires every app that reads your tasks to have its own OAuth client. You only do this once.

1. Go to <https://console.cloud.google.com/> and create a project, or pick an existing one.
2. Open **APIs & Services → Library**, search for **Google Tasks API** and click **Enable**.
3. Set up the consent screen. Google's console now calls this area **Google Auth Platform**. Older consoles call it **APIs & Services → OAuth consent screen**:
   - User type: **External**.
   - Fill in an app name and your email address.
   - Scopes: add `https://www.googleapis.com/auth/tasks`.
   - Test users: add your own Google account.
   - You can leave the app in **Testing** mode. In that mode, Google ends your sign-in after 7 days, so you sign in again every week. To avoid that, open **Audience** and click **Publish app**. A personal app with only you as a user doesn't need verification.
4. Create the client. Open **APIs & Services → Credentials → Create credentials → OAuth client ID**. In **Google Auth Platform**, this is **Clients → Create client**:
   - Application type: **Desktop app**.
   - Copy the **Client ID** and **Client secret**.
5. In Obsidian, go to **Settings → TaskNotes Google Tasks Sync**, paste both values, and click **Sign in**. A browser tab opens. Approve access, and you'll see "Signed in" there and in Obsidian.

The secret of a "Desktop app" client isn't truly confidential (Google says so itself). The plugin keeps this secret, and your access and refresh tokens, out of its other settings. You choose one of two places under **Secrets storage** in settings:

- **secrets.json** (default) — a plain file next to `data.json`, inside `.obsidian/plugins/tasknotes-google-tasks/`. Obsidian Sync, git or any file-based backup moves it like any other vault file, so sign-in follows you to another device. It sits unencrypted on disk, so treat it like a password: if your vault is a git repo, add `.obsidian/plugins/tasknotes-google-tasks/secrets.json` to `.gitignore`.
- **Obsidian Keychain** (Obsidian's own Settings → Keychain, 1.11.4+) — your operating system encrypts it at rest, but it is per-device. It will *not* follow you to another computer or mobile through Obsidian Sync, so you sign in again there. Choose this only if you don't sync this vault to another device.

Switching between the two in settings moves whatever is already saved.

With the Keychain, the plugin uses three named entries. As in BRAT, you pick the **client ID** and **client secret** entries from a list, or create new ones. The plugin writes the third entry, **Sign-in entry name**, and it holds your tokens. Obsidian documents only the first kind, where you create the entry. The plugin writes the tokens entry itself, because the tokens change on every refresh. The client ID is not a normal setting, because `data.json` is easy to share by mistake and the client ID is half of the credentials. Change the sign-in entry name to keep a second sign-in, for example another Google account in the same vault. Obsidian keeps Keychain entries per vault, so another vault does not see them. The old entry stays in the Keychain. The Keychain needs Obsidian 1.11.4 or newer. On an older version the plugin uses `secrets.json` and tells you. By default the tokens stay in the Keychain too, on this device only. A phone cannot sign in, because sign-in needs the desktop app. To use the desktop sign-in on a phone, set **Sign-in tokens** to **secrets.json (syncs, unencrypted)**. The tokens then move to `secrets.json`, and the vault carries them to your other devices. The client ID and secret stay in the Keychain, so create those two entries once on each device. Anyone who reads `secrets.json` can use your Google Tasks, so add it to `.gitignore` if the vault is a git repo. Switching to the Keychain never overwrites an entry that already holds something else. The plugin picks a free name instead, such as `…-tokens-2`. Switching back to the file clears only the tokens entry, because other plugins may share the client entries.

## Mapping lists to contexts

After you sign in (or after any sync), **Settings → Lists and contexts** shows every Google Tasks list on your account. **Refresh lists from Google** reloads that list when you add or rename a list in Google. For each list you want to sync:

1. Type the TaskNotes context it corresponds to, for example `work`. A leading `@` is ignored.
2. Turn on the toggle.

The lists section has two parts. **Your lists** shows the Google lists and the context of each. **Create lists** groups everything that creates a list, in the order you use it: the contexts without a list, then **Create a list**, then the automatic switch.

Rules:

- An enabled list must have a context, and a context can be used by only one list. Problems are shown in orange.
- Under **Contexts without a list**, you'll see every context used by your task notes that no list maps to. Click **Create list** to create a Google list with the context's name and map it in one step. To use another Google list name, type it in the field next to the button first.
- **Create a list** makes a new Google list and maps it to a context. Type the Google list name on the left (for example `Trabalho`) and the TaskNotes context on the right (for example `work`), then click **Create**. The context field suggests the contexts of your notes, and you can type a new one. If you leave it empty, the plugin uses the list name. The two names can differ. The list is created at once, and it syncs from then on.
- **Create lists for new contexts automatically** is off by default. When on, each sync creates a Google list, named like the context, for every context on your notes that has none. It creates at most 3 lists per sync. The plugin never deletes lists. A typo in a context creates a stray list, so turn this on only if a script or another tool writes your contexts.
- The plugin never creates a list when a Google list with that title already exists. It writes a line in the sync log. Map the existing list to the context instead.
- To configure the plugin with a chat or an agent, use the **Copy** button in **Advanced** in the settings, or run the **Copy settings as Markdown** command. **Copy settings as JSON** and **Copy sync state as JSON** copy what `data.json` and `sync-state.json` hold. `secrets.json` is never offered. It copies each setting with its hint and current value, and never a secret.
- A script or an agent can create and map lists through the Obsidian CLI. See [docs/AUTOMATION.md](docs/AUTOMATION.md).
- A Google task can only be in one list. If a task note has several mapped contexts, the **first** one in its `contexts` list decides where the task goes, and the others stay on the note untouched. For example, `contexts: [home, school]` puts the task in the `home` list.
- Task notes with no mapped context are not synced.
- Lists that are turned off, or that have no context, are never touched.

## Syncing

- **Command palette → "Sync with Google Tasks"**, the ribbon icon, or **Sync now** in the settings.
- **Sync automatically** runs every *X* minutes (5 by default). **Sync interval (minutes)** changes the interval.
- **Pause between Google requests** is 0 by default (no pause). A number of milliseconds spreads a large sync over more time. If Google answers that you sent too many requests, the plugin waits and tries again, with any setting.
- **Read from Google** is **Every task, each sync** by default. **Only what changed** asks Google for the tasks that changed since the last read (deleted tasks too), and keeps a copy of the other tasks in `sync-state.json`. It is faster for large lists. A whole list is read again after **Read whole lists again every (hours)** (24 by default, 0 for every sync), the first time, and after any error. Google can return a change after a short delay, so each read starts 5 minutes before the last one.
- **Lists to check in each sync** is 0 by default (all lists). A number such as 2 makes each sync check only that many lists, in turn, so a large account is read in parts. A task in a skipped list waits for its turn.
- **Sync when tasks change** (on by default) syncs about 3 seconds after you create, edit, rename or delete a task note, so you don't have to wait for the interval. Edits made by the sync itself don't trigger another sync.
- **Sync when Obsidian starts** runs a sync once the vault has finished indexing.
- **Only sync automatically on** names the one computer (by hostname) that runs automatic syncs. It's saved with the plugin settings, so every device sees the same choice. If the vault is open on several devices, click **Use this computer** on the one you want, and the others stop syncing on their own, including new ones. The interval, startup and on-change syncs don't run on the others, but the command, ribbon icon and **Sync now** still do. Phones and tablets have no hostname, so they can't be chosen. Leave it blank (the default) for every device to sync. Also available as the **Sync automatically only on this computer** and **Sync automatically on every device** commands.
- The status bar shows the sync status. It stays about the sync: TaskNotes statuses stay in TaskNotes. Hide it with **Show sync status in status bar** or with the **Toggle status bar sync status** command. **Status bar style** has three choices:
  - **Text** (default) shows the time of the last sync, as before, with a short note when something needs attention: `Google Tasks: 14:32 · 2 errors · 1 to decide`, or `paused`, `sign in needed`, `not signed in`.
  - **Compact** shows a task icon and the letter G, for example `✓ G`, and a number after the G when something needs attention. It uses the same icons as **Icon**.
  - **Icon** is minimal. It shows the same small task icon as Compact, without the G. Its colour shows the state: it spins while syncing, it is orange for errors, red when Google ended the sign-in, and grey when paused. A number appears only when something needs attention.
- Hover the status bar for details. It shows the state in a sentence, the last sync time and what it changed. It also shows when the next automatic sync runs and how many subtask decisions wait.
- Click the status bar for the actions. They are **Sync now** (or **Sign in to Google** when needed), **Decide about N subtasks** when some wait, and **Show sync log**. You also get **Pause automatic sync** (or **Resume**) and **Open settings**. Pause is the same as turning off **Sync automatically**.
- A phone has no status bar. There, the sync button in the sidebar opens the same menu, with the summary at the top.

### What syncs

| TaskNotes                       | Google Tasks                                        |
| ------------------------------- | --------------------------------------------------- |
| Title (file name or `title`)    | Title                                               |
| `status` in a completed status  | Completed                                           |
| `status` = default open status  | Needs action                                        |
| any other `status`              | Needs action + `[tasknotes: status=…]` in the notes |
| `due`, or `scheduled` if no due (date part; configurable) | Date                                    |
| Note body                       | Notes (up to 8192 characters)                       |
| First mapped context in `contexts` | Which list the task is in                        |
| `projects` link to a synced task (**Both ways** subtask mode only) | The task's parent (subtask) |
| Priority, then date (only with **Order tasks in Google by priority**) | The task's position in its list |

The plugin sets `completedDate` from Google's completion time when a task becomes completed. It clears the date when someone reopens the task.

Priority, projects, tags, time tracking, recurrence and reminders stay in Obsidian. The plugin does not send them to Google. One exception: projects links can set a task's parent (see [Subtasks](#subtasks)). The plugin never imports Google tasks with no title.

The plugin names new task notes with TaskNotes' filename settings, including a custom filename template if you configure one.

### Dates

Google's API gives each task a single date: the day it's scheduled for. Google calls the field `due`, but its documentation says it isn't a deadline. The separate deadline you can set in the Google Tasks app isn't available to plugins, so it can't be synced.

The **Google Tasks date** setting chooses which TaskNotes date maps to Google's date:

- **Due date, or scheduled date if there's no due date** (default). A note sends its `due` date, or its `scheduled` date if it has no due date. A date changed in Google goes back to the property it came from; new notes from Google get a `due` date. Clearing the date in Google clears both `due` and `scheduled`, so the other one doesn't take its place.
- **Due date only** or **Scheduled date only**. The other date stays in Obsidian.

Only the date is synced. A time of day set in TaskNotes stays in the note as long as the date doesn't change.

### How tasks stay linked

When a pair is linked, the note gets two frontmatter properties:

```yaml
googleTaskId: MTIzNDU2Nzg5
googleTaskListId: MDk4NzY1NDMy
```

If the Google task has links, the note also gets them as a list in `googleTaskLinks`. An example is the email a task came from, with Gmail's "Add to Tasks". **Google task links property** renames this property. The property is informational. The plugin writes it from Google and never reads it back or sends it. Google's API can't create or change a task's links, so a task that you create in Obsidian can't point at an email. To get a real Gmail link, create the task from Gmail. The plugin then imports the task and keeps the link.

Under **Advanced**, **Google task ID property** and **Google list ID property** rename these two properties. Change them only before the first sync, or the plugin no longer finds the links it already wrote.

Google's task ID never changes when you rename a task, and frontmatter moves with the file when you rename it in Obsidian. Renaming either side therefore just syncs the new title across. Don't copy these properties to another note. If two notes share an ID, the second one becomes a new task.

Besides the frontmatter, the plugin keeps its own record of every linked pair in `sync-state.json`, next to `data.json` in `.obsidian/plugins/tasknotes-google-tasks/`. With this record, the plugin can tell what changed since the last sync. The file is separate from the settings in `data.json`, because it is internal bookkeeping that you don't edit. "Reset sync state" below clears this file.

### Conflicts

For each linked pair, the plugin remembers what both sides looked like after the last sync:

- If only one side changed, that side's version is copied to the other side.
- If both sides changed, the most recently modified side wins by default. **When both sides changed** can instead make Obsidian, or Google, always win.

### Moving tasks between lists

- Changing a note's first mapped context (for example `work` → `home`) moves the Google task to the `home` list. Reordering `contexts` so a different mapped context comes first counts as a move too.
- Moving the task to another synced list in Google Tasks swaps the old list's context on the note for the new list's context, in the same position. Other contexts, mapped or not, are kept. This works as long as Google keeps the task's ID. If a Google client re-creates the task instead (new ID), the old note is removed and the moved task is imported as a new note.
- If Google refuses a direct move, the plugin recreates the task in the new list. The task gets a new ID and loses its Gmail links. The plugin writes a warning to the developer console when this happens. It does not write the warning to the sync log.
- Removing every mapped context from a note leaves the Google task where it is, and later changes from Google won't add a context back.
- Edits from Google that don't move the task between lists (title, status, date, notes) never change the note's contexts.

### Deletions

With **Propagate deletions** on (the default), deleting a synced task on one side deletes it on the other. Deleted notes go to Obsidian's trash, so you can recover them. With it off, the pair is just unlinked.

**When a synced note is deleted in Obsidian** can instead mark the Google task completed. The task then stays in Google's completed list and does not disappear. The plugin never re-imports that task. If you delete a parent note that has open subtasks, the **Completing a parent** setting under [Subtasks](#subtasks) decides what happens to them.

As a safety net, a sync refuses to delete more than half of your linked tasks at once (above 5). This protects you if the vault wasn't fully indexed, or if a list was emptied by accident.

### Subtasks

TaskNotes shows a task as a subtask when its `projects` property links to the parent task's note. **Subtask links** mirrors that with Google's subtasks:

- **Google → Obsidian** (default): a Google subtask's note gets a link to its parent's note. The plugin only adds links and never removes them. It sends nothing to Google.
- **Both ways**: also, the first `projects` link to a synced task in the same list makes that task the parent in Google. Removing the link moves the task to the top level. A nesting change in Google updates the links. The first time the plugin sees a task, it adopts Google's existing nesting and never overwrites it. If the parent changed on both sides, **When both sides changed** decides. Under "most recently modified", Google wins, because Google doesn't record when someone moved a task. Google allows only one level and keeps a parent and its subtasks in one list. So these links stay Obsidian-only. They are: a link to a subtask, a link to a task in another list, and a link from a task with its own subtasks. The plugin never nests a task under a completed parent.
- **Off**: no links either way.

Example. This note is a subtask of the task in `Plan trip.md`:

```yaml
---
projects:
  - "[[Plan trip]]"
---
```


In Google Tasks, what happens to a parent also happens to its subtasks. Completing a parent completes its subtasks, and Google won't reopen a subtask while its parent stays completed. Deleting a parent deletes its subtasks. Moving a parent to another list moves its subtasks too. The **Subtasks** settings choose what the plugin does when you complete, delete or move a parent from Obsidian. Each setting defaults to Google's behaviour and marks it "(Google's default)":

- **Completing a parent that has open subtasks**: complete them too, move them to the top level first, or ask. A fourth option keeps the parent open in Google until you complete the subtasks.
- **Deleting a parent that has subtasks**: delete them too (their notes then go to the trash), move them to the top level first, or ask.
- **Moving a parent to another list**: its subtasks move with it, and their notes get the new context. The other option moves them to the top level, where they stay.

| Setting | Options (default first) |
| --- | --- |
| **Completing a parent that has open subtasks** | Complete its subtasks too (Google's default) · Move open subtasks to the top level first · Keep it open in Google until its subtasks are done · Ask me |
| **Deleting a parent that has subtasks** | Delete its subtasks too (Google's default) · Move its subtasks to the top level first · Ask me |
| **Moving a parent to another list** | Its subtasks move with it (Google's default) · Its subtasks move to the top level and stay |


With **Ask me**, the completion or deletion waits, and a window asks once. Reopen any you dismissed with the **Pending subtask decisions** command. Your answer applies at the next sync. Completing or deleting a parent in Google itself is Google's own action, so the plugin just mirrors the result.

### Other options

- **Google Tasks date**: which TaskNotes date maps to the task's date in Google (see below).
- **Order tasks in Google by priority** (off by default): sorts each synced list in Google by TaskNotes priority, then by date, soonest first. It sorts the subtasks under each parent the same way. It uses TaskNotes' own priority weights. Once on, Obsidian owns the order, so the next sync undoes any reordering that you do by hand in Google. Completed tasks aren't moved, and tasks that exist only in Google stay at the bottom. The plugin only moves tasks that are out of place.
- **Sync note body**: turn this off to sync only the title, status and date. The marker line is still maintained.
- **Headings to exclude from sync**: comma-separated headings (for example `Plan, Daybook`) whose sections stay out of what's sent to Google. Pulling a change from Google keeps those sections in the note.
- **Synced section heading**: if set, only that section goes to Google. The plugin uses the first match, at any heading level. It never syncs the rest of the note. This setting takes priority over **Headings to exclude from sync**.
- **Include completed tasks when linking**: by default, completed tasks that have never been synced are skipped in both directions, so your Google history doesn't flood the vault.
- **Use TaskNotes settings**: reads the tasks folder, task tag or property, property names and statuses from TaskNotes. Turn it off to set them yourself.
- **Sync log** (or the **Show sync log** command): lists what the last 50 syncs that changed something did, task by task, plus any errors. It's kept in `sync-state.json`, and a sync that changes nothing adds no entry, so it doesn't cause extra file writes.
- **Reset sync state**: forgets the last-sync snapshot and keeps the frontmatter links. Use it to get past the deletion safety net on purpose. A deletion that the safety net blocked can go through on the next sync.

## Language

The plugin follows the TaskNotes design for languages. **Interface language** is the last setting. It has three kinds of choice:

- **Same as TaskNotes** (default): the plugin uses the language you chose in TaskNotes. If TaskNotes is not installed, it uses the Obsidian language.
- **Same as Obsidian**: the plugin uses the language of Obsidian itself (**Settings → General → Language**). TaskNotes calls this choice System default. It does not use the language of your operating system.
- A language by its own name, for example **Português (Brasil)**.

The plugin ships English and Portuguese. A language that it does not ship shows English. The text on the settings screen, the status bar, the menu and the notices changes at once. Command names change after you reload the plugin.

Some text stays in English on purpose. This includes the messages of the automation API (see [docs/AUTOMATION.md](docs/AUTOMATION.md)), the lines of the sync log, and the text that Google sends back.

To add a language, copy `src/i18n/locales/pt.ts`, translate the values, and add it to `src/i18n/index.ts`. The compiler reports a missing key, and `npm test` checks the placeholders.

## Settings reference

Every setting, its default, and where to read more. The settings screen groups them in the same sections.

| Section | Setting | Default | Details |
| --- | --- | --- | --- |
| Language | Interface language | Same as TaskNotes | [Language](#language) |
| Google account | Secrets storage | secrets.json (file, syncs) | [Setting up Google access](#setting-up-google-access) |
| Google account | Sign-in tokens | Keychain (this device) (Keychain only) | [Setting up Google access](#setting-up-google-access) |
| Google account | Sign-in entry name | google-tasks-tokens (Keychain only) | [Setting up Google access](#setting-up-google-access) |
| Lists and contexts | Create lists for new contexts automatically | Off | [Mapping lists to contexts](#mapping-lists-to-contexts) |
| Sync | Sync automatically | On | [Syncing](#syncing) |
| Sync | Sync interval (minutes) | 5 | [Syncing](#syncing) |
| Sync | Pause between Google requests | 0 | [Syncing](#syncing) |
| Sync | Read from Google | Every task | [Syncing](#syncing) |
| Sync | Read whole lists again every (hours) | 24 | [Syncing](#syncing) |
| Sync | Lists to check in each sync | 0 (all) | [Syncing](#syncing) |
| Sync | Sync when tasks change | On | [Syncing](#syncing) |
| Sync | Sync when Obsidian starts | On | [Syncing](#syncing) |
| Sync | Only sync automatically on | Blank (every device) | [Syncing](#syncing) |
| Sync | Show sync status in status bar | On | [Syncing](#syncing) |
| Sync | Status bar style | Text | [Syncing](#syncing) |
| Behaviour | Google Tasks date | Due date, or scheduled date if there's no due date | [Dates](#dates) |
| Behaviour | Sync note body | On | [Other options](#other-options) |
| Behaviour | Headings to exclude from sync | Blank | [Other options](#other-options) |
| Behaviour | Synced section heading | Blank | [Other options](#other-options) |
| Behaviour | When both sides changed | Most recently modified side wins | [Conflicts](#conflicts) |
| Behaviour | Order tasks in Google by priority | Off | [Other options](#other-options) |
| Behaviour | Propagate deletions | On | [Deletions](#deletions) |
| Behaviour | When a synced note is deleted in Obsidian | Delete the Google task | [Deletions](#deletions) |
| Behaviour | Include completed tasks when linking | Off | [Other options](#other-options) |
| Subtasks | Subtask links | Google → Obsidian | [Subtasks](#subtasks) |
| Subtasks | Completing a parent that has open subtasks | Complete its subtasks too (Google's default) | [Subtasks](#subtasks) |
| Subtasks | Deleting a parent that has subtasks | Delete its subtasks too (Google's default) | [Subtasks](#subtasks) |
| Subtasks | Moving a parent to another list | Its subtasks move with it (Google's default) | [Subtasks](#subtasks) |
| TaskNotes | Use TaskNotes settings | On | [Other options](#other-options) |
| Advanced | Google task ID property | `googleTaskId` | [How tasks stay linked](#how-tasks-stay-linked) |
| Advanced | Google list ID property | `googleTaskListId` | [How tasks stay linked](#how-tasks-stay-linked) |
| Advanced | Google task links property | `googleTaskLinks` | [How tasks stay linked](#how-tasks-stay-linked) |

## Files and data

The plugin keeps these files in `.obsidian/plugins/tasknotes-google-tasks/`:

| File | Holds |
| --- | --- |
| `data.json` | Your settings. |
| `sync-state.json` | The record of each linked pair, the IDs the plugin ignores, pending subtask questions, the sync log, and your Google lists with the context of each. |
| `secrets.json` | Your OAuth client ID and secret, and your tokens. Only with the default **Secrets storage**. With the Keychain and **Sign-in tokens** set to the file, only your tokens. |

The plugin adds these properties to task notes: `googleTaskId`, `googleTaskListId`, `googleTaskLinks` (the names are settings), `completedDate`, and `contexts` and `projects` links when it follows a Google list or subtask. In Google, it adds a marker line to the notes of a task with a TaskNotes status that Google doesn't have.

**Sharing your settings.** Some people publish or share `data.json` (a public garden, dotfiles). It holds no secret, no Google list name or ID, and no note path. It does hold the name of your computer in **Only sync automatically on**, and the names of your Keychain entries. Clear the first one if you want to keep it private. Keep `sync-state.json` and `secrets.json` out of anything you share. The context-to-list mapping does not travel with `data.json`: on a new vault, sign in, refresh the lists and map them again.

The plugin sends data only to Google: `accounts.google.com` and `oauth2.googleapis.com` for sign-in, and `tasks.googleapis.com` for your tasks. During sign-in, a short-lived local server on `127.0.0.1` receives Google's reply.

**Upgrading.** Older versions kept your sign-in, the linked-pair records and the list mappings in `data.json`. On the first start after the upgrade, the plugin moves them to `secrets.json` and `sync-state.json` and removes them from `data.json`. You stay signed in. The plugin never overwrites a newer `secrets.json` or `sync-state.json` with the old fields. Going back to an older version is not supported. It does not read the new files, so it asks you to sign in again and starts without its records.

To remove the plugin, click **Sign out** (this revokes the plugin's access at Google), then uninstall it. Uninstalling deletes the files above. It keeps the properties in your notes and the tasks in Google. If you can't sign out, remove the app at <https://myaccount.google.com/permissions>.


## Troubleshooting

- **"Google ended your sign-in"**: the plugin shows a notice with the likely cause. It pauses the automatic syncs and shows "sign in needed" in the status bar. The most common cause is an OAuth app in Testing mode, which ends sign-in after 7 days. Publish the app (see step 3 above) and sign in again. Other causes: you revoked the app's access, you reset the client secret, or you did not use the plugin for 6 months. The notice says how many days the sign-in lasted. A sign-in from an older version has no date, so the notice lists the common causes instead.
- **"Google did not return a refresh token"**: remove the app at <https://myaccount.google.com/permissions> and sign in again.
- **"Set a Google OAuth client ID in the plugin settings first" or "Not signed in"**: finish [Setting up Google access](#setting-up-google-access).
- **"No lists are mapped to contexts; nothing to sync."**: turn on at least one list under **Lists and contexts**, with a context ([Mapping lists to contexts](#mapping-lists-to-contexts)).
- **"Context … is mapped to both … and …"**: two lists use the same context. Give one list a different context.
- **"Refusing to delete N of M linked tasks in one sync"**: the deletion safety net stopped the sync ([Deletions](#deletions)). First check that the vault finished indexing and that you did not empty a list by accident. If you want the deletions, use **Reset sync state**.
- **A task got a new ID and lost its Gmail link**: Google refused to move it, so the plugin recreated it ([Moving tasks between lists](#moving-tasks-between-lists)). Create tasks from Gmail again to get a link.
- **Two notes became one task, or a copied note created a new task**: two notes had the same `googleTaskId`. Delete `googleTaskId` and `googleTaskListId` from the copy.
- **What did the last sync do?** Open the sync log: **Show sync log**, or **Sync log** under **Advanced**.
- **A file named `sync-state.json.corrupt-…` or `secrets.json.corrupt-…` appeared**: the plugin found a damaged file, saved a copy, and started with an empty one. For `secrets.json`, sign in again. For `sync-state.json`, the next sync links your notes again from their `googleTaskId` properties. Where a note and its Google task differ, **When both sides changed** decides which side wins. Open the copy in a text editor to recover anything you need.
- **A task doesn't sync**: check that the note is a TaskNotes task (it has the task tag or property) and has a context mapped to an enabled list.
- **Reporting a problem**: open an issue and paste the output of **Copy settings as Markdown** and **Copy sync state as JSON** (**Advanced**). The first has no secrets. The second has the sync log, with the time each logged sync took. It has task paths and, with **Read from Google** set to **Only what changed**, no task text (the copy leaves that out). Read both before you post them, and remove what you want to keep private.
- A sync that takes long writes a warning to the developer console: more than 10 s reading Google, 2 s scanning the notes, or 30 s in all.
- Detailed logs go to the developer console (`Ctrl/Cmd+Shift+I`), prefixed with `[tasknotes-google-tasks]`. Debug-level messages may need "Verbose" enabled in the console.

## Development

```bash
npm install
npm run dev        # rebuild main.js on change
npm test           # unit tests
npm run test:integration -- <path to secrets.json> [name filter]   # real Google Tasks, see below
npm run build      # type-check and production build
npm run package    # build and write dist/tasknotes-google-tasks/ and a zip
```

The integration test runs the real sync engine, with an in-memory vault. It uses two lists that it creates in your Google account (named `zz-tasknotes-it-…`) and deletes at the end. It maps only those two lists, so it never reads or changes your own lists. Pass the path to the plugin's `secrets.json` (or an older `data.json` that still holds the sign-in), or to a file with the same `clientId`, `clientSecret` and `tokens.refreshToken`. The test needs a network connection and your credentials, so it isn't part of `npm test`.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the code is organised, and [docs/PUBLISHING.md](docs/PUBLISHING.md) for releases.

## License

[Moby Dick General Public License](LICENSE).
