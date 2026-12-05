/** How long the phases of one sync took, in milliseconds. */
export interface Timings {
	google: number;
	scan: number;
	total: number;
}

/** A phase slower than this is reported as a warning. */
export const SLOW_MS = { google: 10_000, scan: 2_000, total: 30_000 };

const label = { google: "Reading from Google", scan: "Scanning the notes", total: "The whole sync" } as const;

export function slowWarnings(t: Timings, notes: number): string[] {
	return (Object.keys(SLOW_MS) as (keyof Timings)[])
		.filter((k) => t[k] > SLOW_MS[k])
		.map((k) => `${label[k]} took ${(t[k] / 1000).toFixed(1)} s (over ${SLOW_MS[k] / 1000} s), for ${notes} task note(s).`);
}
