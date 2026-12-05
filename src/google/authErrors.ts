/** Pure helpers for a sign-in that Google has ended. No Obsidian imports, so unit tests can run them. */

const DAY_MS = 86_400_000;
/** Google ends a Testing-mode app's refresh token after 7 days. A little under that still fits the pattern. */
const TESTING_MODE_DAYS = 6.5;

/** Google's answer when it refuses a refresh token: revoked, expired, or the client was reset. */
export function isInvalidGrant(status: number, body: unknown): boolean {
	return status === 400 && typeof body === "object" && body !== null && (body as { error?: unknown }).error === "invalid_grant";
}

/**
 * What to tell the user when Google ended the sign-in. `issuedAt` is when they
 * last signed in, if the plugin knows it (sign-ins from before this field
 * existed don't have it).
 */
export function signInEndedMessage(issuedAt: number | undefined, now: number): string {
	const base = "Google ended your sign-in. Sign in again in the plugin settings.";
	if (!issuedAt) {
		return `${base} Common causes: your Google OAuth app is in Testing mode, which ends sign-in after 7 days. You revoked the app's access. You reset the client secret. You did not use it for 6 months.`;
	}
	const days = (now - issuedAt) / DAY_MS;
	if (days >= TESTING_MODE_DAYS) {
		return `${base} It ended ${Math.floor(days)} days after you signed in. A Google OAuth app in Testing mode ends sign-in after 7 days. If your app is in Testing mode, publish it (Google Cloud Console → Google Auth Platform → Audience), then sign in again.`;
	}
	return `${base} It ended ${days < 1 ? "less than a day" : `${Math.floor(days)} days`} after you signed in, which is too soon for Testing mode. Common causes: you revoked the app's access, or you reset the client secret.`;
}

/** Thrown when the user cancels a sign-in that is waiting for the browser. Not a failure. */
export class SignInCancelledError extends Error {
	constructor() {
		super("Sign-in cancelled.");
		this.name = "SignInCancelledError";
	}
}

/** Thrown when Google refuses to refresh a token because the sign-in ended. Signing in again is the only fix. */
export class SignInEndedError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "SignInEndedError";
	}
}
