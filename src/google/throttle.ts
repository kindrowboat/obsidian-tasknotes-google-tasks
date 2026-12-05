/** When to retry a Google request, and how long to wait. No Obsidian imports, so tests can run it. */

/** 429 means Google refused the request for rate, so it is safe to repeat. 503 is retried for reads only. */
export const RETRY_STATUSES = [429, 503];
export const MAX_RETRIES = 4;

/** The wait before retry number `attempt` (0 for the first retry). Uses Retry-After (seconds) when Google sends it. */
export function retryDelayMs(attempt: number, retryAfter?: string | number | null): number {
	const seconds = Number(retryAfter);
	if (retryAfter !== undefined && retryAfter !== null && retryAfter !== "" && Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 60_000);
	return Math.min(1000 * 2 ** attempt, 30_000);
}

export function shouldRetry(status: number, method: string, attempt: number): boolean {
	if (attempt >= MAX_RETRIES || !RETRY_STATUSES.includes(status)) return false;
	return status === 429 || method === "GET";
}
