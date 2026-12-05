# Automation: create and map Google lists from a script or an agent

This page is for a script or an AI agent that works through the Obsidian CLI. It also helps a person who wants to script the same steps.

## What you can do

- Show the Google lists and the TaskNotes context of each.
- Create a Google list and map it to a context. The list name can differ from the context.
- Change the context of a list, or turn its sync on or off.
- Run a sync and read what it changed.

You cannot rename or delete a Google list with the plugin. The plugin never deletes a list.

## Before you start

1. Obsidian must be open, with the CLI turned on ([help.obsidian.md/cli](https://help.obsidian.md/cli)). Check with `obsidian help`.
2. The plugin must be loaded in the vault, and signed in to Google.
3. Know the vault name. Pass it as `--vault <name>` (or `vault=<name>` as the first word of a raw `obsidian` call).
4. Do not edit `data.json` or `sync-state.json` while Obsidian runs. The plugin writes its settings from memory, so your edit is lost. Use the functions on this page.

## Rules for an agent

- **Ask the user first** before `create-list`. It adds a list to their Google account. Show the Google list name and the context, and wait for a yes.
- **Ask the user first** before `map --enabled true`. The tasks of that list start to sync into the vault.
- A `sync` changes notes and Google tasks. Run it only when the user asked for it.
- Never put secrets, tokens or the user's email in a command or a log.
- Read the output of every command. The Obsidian CLI exits with status 0 even when a command fails.
- Prefer `lists` first, so you work from the lists that exist now.

## The helper

`scripts/tngt-lists.mjs` calls the plugin for you. It needs Node 18 or newer and has no dependencies.

```bash
node scripts/tngt-lists.mjs --vault "My Vault" lists
node scripts/tngt-lists.mjs --vault "My Vault" create-list --context work --title Trabalho --yes
node scripts/tngt-lists.mjs --vault "My Vault" map --title Trabalho --context work --enabled true
node scripts/tngt-lists.mjs --vault "My Vault" sync
node scripts/tngt-lists.mjs help --json     # the commands as data
```

| Command | What it does | Changes |
| --- | --- | --- |
| `lists` | Refreshes the lists from Google, then shows each list with its context and sync switch. `--no-refresh` skips the refresh. | Nothing |
| `create-list --context C [--title T] --yes` | Creates a Google list named T (default: C) and maps it to the context C, with the sync on. | Google |
| `map (--id I \| --title T) [--context C] [--enabled true\|false]` | Changes the context or the sync switch of an existing list. | Plugin settings |
| `sync` | Runs a sync and shows what it changed. | Notes and Google tasks |

Options:

- `--json` prints the plugin's answer as JSON, for a program to read.
- `--vault <name>` picks the vault. Without it, the CLI uses the vault of the current folder, then the last focused vault.
- On Windows the helper runs `Obsidian.com`. Set `OBSIDIAN_CLI` to another path if the CLI is not on your `PATH`.

Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Done. |
| 1 | The plugin refused. The message says why, for example "The context "work" already maps to the list "Work"." |
| 2 | Wrong usage, for example a missing option or `create-list` without `--yes`. Nothing ran. |
| 3 | Obsidian or the plugin is not available. |

Every answer has `ok` (true or false) and `message` (one sentence).

## The functions behind it

The plugin exposes these functions on its instance. Each returns a JSON-safe result and never throws for a normal refusal.

| Function | Returns |
| --- | --- |
| `createList(context, title = "")` | `{ ok, message, list?: { id, title, context } }` |
| `mapList({ id?, title?, context?, enabled? })` | `{ ok, message }` |
| `getLists()` | `[{ id, title, context, enabled, present }]` |
| `refreshLists()` | Nothing. Call it before `getLists()` to see Google's current lists. |
| `runSync()` | `{ ok, message, summary? }` |

The rules the plugin applies:

- `createList` refuses a context that already maps to a list, and a title that Google already has (compared without case).
- `mapList` refuses an enabled list with no context, a context that another enabled list uses, and a list that no longer exists in Google.
- `mapList` finds a list by `id`, or by `title`. If two lists have the same title, use the `id`.

## Calling the functions directly

`obsidian eval` runs JavaScript in the app. The result must be a string, so call `JSON.stringify`. Use an async function that you call at once. The CLI treats code with a top-level `await` differently from code without one, and this form works in both cases.

```bash
obsidian vault="My Vault" eval code="(async () => { const p = app.plugins.plugins['tasknotes-google-tasks']; return JSON.stringify(await p.createList('work', 'Trabalho')); })()"
```

Quote the value for your shell. A `\n` in the code becomes a newline, so do not write a `\n` inside a string. The helper escapes every value for you, so prefer it.

An Obsidian command (`obsidian command id=tasknotes-google-tasks:sync`) also works for `sync`, `refresh-lists` and `sign-in`. A command takes no arguments and prints nothing, so it cannot create a list for a named context.

## Common jobs

**Give a context a Google list with another name**

1. `lists`: check that no list already has that name or that context.
2. Ask the user to confirm the Google list name and the context.
3. `create-list --context work --title Trabalho --yes`.
4. `sync`.

**Map a list that already exists**

1. `lists`: copy the `id` of the list.
2. `map --id <id> --context work --enabled true` (after the user agrees).
3. `sync`.

**Let a sync create the lists**

Turn on **Create lists for new contexts automatically** in the settings. Each sync then creates a list, named like the context, for every context on your notes that has none. It creates at most 3 per sync. A typo in a context creates a stray list, so use this only when a script writes the contexts.

## Limits

- The CLI works only with Obsidian open.
- After you install a new plugin build, disable and enable the plugin so Obsidian loads it.
- Subtask questions that a sync raises ("Ask me" mode) open a window in Obsidian. A script cannot answer them.
