/** Names of the Obsidian Keychain entries (Settings → Keychain) that hold the sign-in. No Obsidian imports, so tests can run it. */
export interface KeychainNames {
	clientId: string;
	clientSecret: string;
	/** The access and refresh tokens, as JSON. The plugin writes this entry. Change the name to keep a second sign-in. */
	tokens: string;
}

export const DEFAULT_KEYCHAIN_NAMES: KeychainNames = {
	clientId: "google-tasks-client-id",
	clientSecret: "google-tasks-client-secret",
	tokens: "google-tasks-tokens",
};

/** Obsidian accepts lowercase letters, digits and dashes. Turn anything else into a dash. */
export function toSecretId(input: string): string {
	return input.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * The first of `base`, `base-2`, `base-3`… that is empty in the keychain or already holds `value`.
 * Switching to the keychain uses this, so it never overwrites an entry that another vault or plugin uses.
 */
export function freeSecretId(base: string, value: string, read: (id: string) => string | null): string {
	for (let n = 1; ; n++) {
		const id = n === 1 ? base : `${base}-${n}`;
		const existing = read(id);
		if (!existing || existing === value) return id;
	}
}
