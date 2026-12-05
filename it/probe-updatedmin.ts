// Probe: what does Google return for tasks.list with updatedMin? Uses a throwaway list. Never prints secrets.
// Usage: npx tsx --tsconfig it/tsconfig.json it/probe-updatedmin.ts <data.json with the sign-in>
import { readFileSync } from "node:fs";

const creds = JSON.parse(readFileSync(process.argv[2], "utf8"));
const B = "https://tasks.googleapis.com/tasks/v1";
let token = "";
async function call(method: string, path: string, q?: Record<string, string>, body?: unknown) {
	if (!token) {
		const r = await fetch("https://oauth2.googleapis.com/token", {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: creds.tokens.refreshToken, grant_type: "refresh_token" }),
		});
		if (!r.ok) throw new Error("token refresh failed " + r.status);
		token = (await r.json()).access_token;
	}
	const res = await fetch(B + path + (q ? "?" + new URLSearchParams(q) : ""), {
		method,
		headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
		body: body ? JSON.stringify(body) : undefined,
	});
	if (res.status >= 400) throw new Error(`${method} ${path} ${res.status}`);
	return res.status === 204 ? undefined : res.json();
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const all = { showCompleted: "true", showHidden: "true", showDeleted: "true", maxResults: "100" };

const list = await call("POST", "/users/@me/lists", undefined, { title: "tngt-probe-" + Date.now() });
const L = list.id as string;
try {
	const mk = (title: string) => call("POST", `/lists/${L}/tasks`, undefined, { title });
	const [a, b, c, d] = [await mk("A edited"), await mk("B deleted"), await mk("C completed"), await mk("D untouched")];
	const name = (id: string) => ({ [a.id]: "A", [b.id]: "B", [c.id]: "C", [d.id]: "D" })[id] ?? id;
	console.log("created at (Google clock):", [a, b, c, d].map((t) => t.updated).join(" "));
	await sleep(3000);
	const cut = new Date(Date.now() - 1500).toISOString(); // Marker before the changes, in the local clock.
	const local = new Date().toISOString();
	await sleep(1500);
	await call("PATCH", `/lists/${L}/tasks/${a.id}`, undefined, { title: "A edited again" });
	await call("DELETE", `/lists/${L}/tasks/${b.id}`);
	await call("PATCH", `/lists/${L}/tasks/${c.id}`, undefined, { status: "completed" });
	const show = async (label: string, q: Record<string, string>) => {
		const r = await call("GET", `/lists/${L}/tasks`, q);
		console.log(label, "=>", (r.items ?? []).map((t: any) => name(t.id) + (t.deleted ? "(deleted)" : "") + (t.status === "completed" ? "(completed)" : "") + (t.hidden ? "(hidden)" : "")).sort().join(", ") || "(none)");
	};
	console.log("local clock vs Google:", local);
	await show("full, everything        ", all);
	await show("updatedMin, everything  ", { ...all, updatedMin: cut });
	await show("updatedMin, no showDeleted", { ...all, showDeleted: "false", updatedMin: cut });
	await show("updatedMin, no showCompleted/hidden", { showDeleted: "true", updatedMin: cut, maxResults: "100" });
	await show("updatedMin far future   ", { ...all, updatedMin: new Date(Date.now() + 3600e3).toISOString() });
	await show("updatedMin 1 hour ago   ", { ...all, updatedMin: new Date(Date.now() - 3600e3).toISOString() });
} finally {
	await call("DELETE", `/users/@me/lists/${L}`).catch(() => {});
	console.log("throwaway list deleted");
}
