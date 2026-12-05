#!/usr/bin/env node
// Create and map Google Tasks lists from a script or an agent, through the Obsidian CLI.
// It calls the plugin's public functions with `obsidian eval`, because Obsidian commands take no arguments
// and print nothing. See docs/AUTOMATION.md. Needs Node 18 or newer, Obsidian running, and the plugin signed in.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const PLUGIN_ID = "tasknotes-google-tasks";

/** One entry per command. `help` prints this, so a script or an agent can read what exists. */
export const COMMANDS = {
	lists: {
		summary: "Refresh the lists from Google, then show each list with its context and sync switch.",
		options: { "--no-refresh": "Skip the refresh and show the lists the plugin already knows." },
		changes: "nothing",
	},
	"create-list": {
		summary: "Create a Google list and map it to a TaskNotes context. The sync switch is on.",
		options: { "--context": "TaskNotes context (required), for example work.", "--title": "Google list name. Default: the context name.", "--yes": "Required. Creating a list changes your Google account." },
		changes: "Google (adds a list)",
	},
	map: {
		summary: "Change the context or the sync switch of an existing list.",
		options: { "--id": "List id, from `lists`. Use it or --title.", "--title": "List title, any case.", "--context": "New TaskNotes context.", "--enabled": "true or false: sync this list or not." },
		changes: "plugin settings (a list with --enabled true starts to sync its tasks into the vault)",
	},
	sync: {
		summary: "Run a sync now and show what it changed.",
		options: {},
		changes: "notes and Google tasks",
	},
	help: { summary: "Show this help. With --json, show it as data.", options: {}, changes: "nothing" },
};

export const EXIT = { ok: 0, refused: 1, usage: 2, unavailable: 3 };

export class UsageError extends Error {}

/** Read `--name value` and `--flag` words. Unknown options are an error, so a typo never runs half a command. */
export function parseArgs(argv) {
	const out = { command: undefined, vault: undefined, json: false, flags: new Set(), values: {} };
	const valued = new Set(["--vault", "--context", "--title", "--id", "--enabled"]);
	const flags = new Set(["--json", "--yes", "--no-refresh", "--help"]);
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (valued.has(a)) {
			const v = argv[++i];
			if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value.`);
			if (a === "--vault") out.vault = v;
			else out.values[a.slice(2)] = v;
		} else if (flags.has(a)) {
			if (a === "--json") out.json = true;
			else out.flags.add(a.slice(2));
		} else if (a.startsWith("--")) {
			throw new UsageError(`Unknown option ${a}. Run: help`);
		} else if (out.command === undefined) {
			out.command = a;
		} else {
			throw new UsageError(`Unexpected word "${a}". Quote values that have spaces.`);
		}
	}
	if (out.flags.has("help")) out.command = "help";
	return out;
}

/** The statements and the one expression that `obsidian eval` runs in Obsidian. `fullCode` wraps them. */
export function buildCode(args) {
	const q = JSON.stringify; // embeds a value as a JavaScript literal, so no quoting trick can leak into the code
	const { command, values, flags } = args;
	if (!COMMANDS[command] || command === "help") throw new UsageError(`Unknown command "${command}". Run: help`);
	let expr;
	if (command === "lists") {
		const refresh = flags.has("no-refresh") ? "" : "await p.refreshLists();\n";
		return { prefix: `${refresh}`, expr: `{ ok: true, lists: p.getLists() }` };
	}
	if (command === "create-list") {
		if (!values.context) throw new UsageError("create-list needs --context.");
		if (!flags.has("yes")) throw new UsageError("create-list creates a list in your Google account. Run it again with --yes after the user agrees.");
		expr = `await p.createList(${q(values.context)}, ${q(values.title ?? "")})`;
	} else if (command === "map") {
		if (!values.id && !values.title) throw new UsageError("map needs --id or --title.");
		if (values.context === undefined && values.enabled === undefined) throw new UsageError("map needs --context, --enabled, or both.");
		if (values.enabled !== undefined && !["true", "false"].includes(values.enabled)) throw new UsageError("--enabled is true or false.");
		const change = { id: values.id, title: values.title, context: values.context, enabled: values.enabled === undefined ? undefined : values.enabled === "true" };
		expr = `await p.mapList(${q(change)})`;
	} else {
		expr = "await p.runSync()";
	}
	return { prefix: "", expr };
}

const PREFIX = `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
if (!p) throw new Error("The plugin ${PLUGIN_ID} is not loaded in this vault.");
`;

/**
 * Wrap the statements in an async function that is called at once. `obsidian eval` treats code with a top-level
 * `await` differently from code without one (the first needs `return`, the second must not have it). The wrapper
 * behaves the same either way, and the CLI waits for the promise.
 */
export function fullCode({ prefix, expr }) {
	return `(async () => {
${PREFIX}${prefix}return JSON.stringify(${expr});
})()`;
}

/** The CLI exits 0 even when it fails, so read the text. Results start with "=> ", failures with "Error:". */
export function parseOutput(text) {
	const t = text.trim();
	if (t.startsWith("=> ")) {
		try { return { payload: JSON.parse(t.slice(3)) }; } catch { return { error: `The plugin returned something that is not JSON: ${t.slice(3, 200)}` }; }
	}
	if (t === "(no output)") return { error: "Obsidian ran the code, but it returned nothing." };
	return { error: t || "The Obsidian CLI printed nothing. Is Obsidian open, with the CLI turned on?" };
}

export function render(command, payload) {
	if (command === "lists") {
		if (payload.lists.length === 0) return "No lists. Sign in, then run again.";
		return payload.lists.map((l) => `${l.enabled ? "[x]" : "[ ]"} ${l.title}  context: ${l.context || "(none)"}  id: ${l.id}${l.present ? "" : "  (gone from Google)"}`).join("\n");
	}
	return payload.message ?? JSON.stringify(payload);
}

export function helpText() {
	const lines = ["Usage: node scripts/tngt-lists.mjs [--vault <name>] [--json] <command> [options]", "", "Commands:"];
	for (const [name, c] of Object.entries(COMMANDS)) {
		lines.push(`  ${name.padEnd(12)}${c.summary}`);
		for (const [o, d] of Object.entries(c.options)) lines.push(`      ${o.padEnd(14)}${d}`);
	}
	lines.push("", "Exit codes: 0 done, 1 the plugin refused (the message says why), 2 wrong usage, 3 Obsidian or the plugin is unavailable.", "Set OBSIDIAN_CLI to the path of the Obsidian CLI if it is not on your PATH.");
	return lines.join("\n");
}

function main(argv) {
	let args;
	try {
		args = parseArgs(argv);
		if (!args.command) throw new UsageError("Give a command. Run: help");
		if (args.command === "help") {
			console.log(args.json ? JSON.stringify({ commands: COMMANDS, exitCodes: EXIT }, null, 2) : helpText());
			return EXIT.ok;
		}
		const code = fullCode(buildCode(args));
		// On Windows the console wrapper is Obsidian.com. Obsidian.exe prints nothing.
		const cli = process.env.OBSIDIAN_CLI ?? (process.platform === "win32" ? "Obsidian.com" : "obsidian");
		const cliArgs = [...(args.vault ? [`vault=${args.vault}`] : []), "eval", `code=${code}`];
		const run = spawnSync(cli, cliArgs, { encoding: "utf8" });
		if (run.error) throw Object.assign(new Error(`Could not run the Obsidian CLI (${cli}): ${run.error.message}`), { unavailable: true });
		const { payload, error } = parseOutput(run.stdout ?? "");
		if (error) throw Object.assign(new Error(error), { unavailable: true });
		console.log(args.json ? JSON.stringify(payload) : render(args.command, payload));
		return payload.ok === false ? EXIT.refused : EXIT.ok;
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		if (args?.json) console.log(JSON.stringify({ ok: false, message }));
		else console.error(message);
		return e instanceof UsageError ? EXIT.usage : EXIT.unavailable;
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
