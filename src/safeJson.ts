/** The little of Obsidian's DataAdapter that this needs. No Obsidian imports, so tests can use a fake. */
export interface TextAdapter {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
}

/**
 * Read a JSON object file, filling missing fields from `defaults` (a deep copy, so callers can mutate the result).
 * - No file: the defaults.
 * - A file that can't be read: the error is thrown. Starting empty would let the next save overwrite it.
 * - A file that isn't a JSON object: the text is copied to `<path>.corrupt-<time>` first, then the defaults are
 *   returned, so a damaged sync-state.json or secrets.json can be recovered by hand.
 */
export async function readJsonObject<T extends object>(adapter: TextAdapter, path: string, defaults: T): Promise<T> {
	if (!(await adapter.exists(path))) return structuredClone(defaults);
	const raw = await adapter.read(path);
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { /* handled below */ }
	if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return { ...structuredClone(defaults), ...parsed };
	const backup = `${path}.corrupt-${Date.now()}`;
	await adapter.write(backup, raw);
	console.error(`[tasknotes-google-tasks] ${path} is not valid JSON. Saved a copy to ${backup} and started empty.`);
	return structuredClone(defaults);
}
