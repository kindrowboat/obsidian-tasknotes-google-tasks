import { App, normalizePath, Vault } from "obsidian";
import type { TokenSet } from "./google/auth";
import { readJsonObject } from "./safeJson";
import type { KeychainNames } from "./keychainNames";

/** OAuth client credentials and tokens. Kept out of data.json; see SecretsStore. */
export interface Secrets {
	clientId: string;
	clientSecret: string;
	tokens: TokenSet | null;
}

export const DEFAULT_SECRETS: Secrets = { clientId: "", clientSecret: "", tokens: null };

/** Where secrets are kept, chosen in settings. "file" is the default and keeps existing installs working as before. */
export type SecretsBackend = "file" | "os";

/** With the Keychain: where the sign-in tokens go. "file" lets another device, such as a phone, reuse the desktop sign-in. */
export type TokensLocation = "keychain" | "file";

export interface SecretsStore {
	/** True if this store reads or writes secrets.json. Two such stores share one file, so clearing the old one would erase the new one. */
	readonly usesFile: boolean;
	load(): Promise<Secrets>;
	save(secrets: Secrets): Promise<void>;
	/** Best-effort: remove whatever this backend holds, used when the user switches to the other one. */
	clear(): Promise<void>;
}

const FILE_NAME = "secrets.json";

/**
 * Reads and writes secrets.json next to data.json (via the vault adapter, so this
 * works on every platform, not just desktop). A plain file, so Obsidian Sync, git
 * or any other file-based backup moves it like any other vault file: sign-in
 * follows you to another device. It sits unencrypted on disk, same as every other
 * vault file; see the README for a .gitignore recommendation if this vault is also
 * a git repo.
 */
export class FileSecretsStore implements SecretsStore {
	readonly usesFile = true;
	constructor(private adapter: Vault["adapter"], private pluginDir: string) {}

	private get path(): string {
		return normalizePath(`${this.pluginDir}/${FILE_NAME}`);
	}

	async load(): Promise<Secrets> {
		return readJsonObject(this.adapter, this.path, DEFAULT_SECRETS);
	}

	async save(secrets: Secrets): Promise<void> {
		await this.adapter.write(this.path, JSON.stringify(secrets));
	}

	async clear(): Promise<void> {
		try {
			if (await this.adapter.exists(this.path)) await this.adapter.remove(this.path);
		} catch {
			/* best-effort */
		}
	}
}

/**
 * Keeps the sign-in in Obsidian's Keychain (Settings → Keychain, since 1.11.4), encrypted at rest by the OS.
 * Three entries, named in settings. The user picks the client ID and secret entries, as in BRAT. The plugin
 * writes the tokens entry. Another tokens name keeps a second sign-in, for example a second Google account.
 * Keychain entries are per-device: they do NOT follow the vault through Obsidian Sync.
 */
export class OsSecretsStore implements SecretsStore {
	readonly usesFile = false;
	/** `tokensHere` false leaves the tokens to another store (see HybridSecretsStore). */
	constructor(private app: App, private names: () => KeychainNames, private tokensHere = true) {}

	private read(id: string): string {
		return id ? this.app.secretStorage.getSecret(id) ?? "" : "";
	}

	async load(): Promise<Secrets> {
		const n = this.names();
		let tokens: Secrets["tokens"] = null;
		if (this.tokensHere) try { tokens = JSON.parse(this.read(n.tokens)) ?? null; } catch { /* no tokens yet */ }
		return { clientId: this.read(n.clientId), clientSecret: this.read(n.clientSecret), tokens };
	}

	async save(secrets: Secrets): Promise<void> {
		const n = this.names();
		// An empty client ID or secret never overwrites an entry the user chose.
		if (n.clientId && secrets.clientId) this.app.secretStorage.setSecret(n.clientId, secrets.clientId);
		if (n.clientSecret && secrets.clientSecret) this.app.secretStorage.setSecret(n.clientSecret, secrets.clientSecret);
		if (this.tokensHere && n.tokens) this.app.secretStorage.setSecret(n.tokens, secrets.tokens ? JSON.stringify(secrets.tokens) : "");
	}

	async clear(): Promise<void> {
		// SecretStorage has no delete, so an empty value is as close as the API allows. Only the tokens entry
		// belongs to this plugin. The client entries may be shared with others, so they stay.
		const { tokens } = this.names();
		if (this.tokensHere && tokens) this.app.secretStorage.setSecret(tokens, "");
	}
}

/**
 * Client ID and secret in the Keychain, tokens in secrets.json. The vault carries the tokens to other
 * devices, which then sign in without the desktop browser flow. The file holds the tokens only.
 */
export class HybridSecretsStore implements SecretsStore {
	readonly usesFile = true;
	constructor(private keychain: OsSecretsStore, private file: FileSecretsStore) {}

	async load(): Promise<Secrets> {
		return { ...(await this.keychain.load()), tokens: (await this.file.load()).tokens };
	}

	async save(secrets: Secrets): Promise<void> {
		await this.keychain.save(secrets);
		await this.file.save({ clientId: "", clientSecret: "", tokens: secrets.tokens });
	}

	async clear(): Promise<void> {
		await this.keychain.clear(); // the client entries stay, see OsSecretsStore.clear
		await this.file.clear();
	}
}

export function createSecretsStore(backend: SecretsBackend, app: App, pluginDir: string, names: () => KeychainNames, tokens: TokensLocation): SecretsStore {
	const file = new FileSecretsStore(app.vault.adapter, pluginDir);
	if (backend !== "os") return file;
	return tokens === "file" ? new HybridSecretsStore(new OsSecretsStore(app, names, false), file) : new OsSecretsStore(app, names);
}
