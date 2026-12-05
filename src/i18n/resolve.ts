/**
 * Which language the plugin shows. No Obsidian imports, so tests can run it.
 * It follows the TaskNotes design: the same language codes ("pt" is Brazilian Portuguese),
 * a "system" choice that means the Obsidian language (the caller passes it as `preferences`), and English when a language is unknown.
 */

/** Native names, as TaskNotes shows them. Only the languages this plugin ships appear in the picker. */
export const NATIVE_NAMES: Record<string, string> = {
	en: "English", fr: "Français", de: "Deutsch", es: "Español", it: "Italiano",
	pt: "Português (Brasil)", ru: "Русский", zh: "简体中文", ja: "日本語", ko: "한국어",
};

export const DEFAULT_LOCALE = "en";

/** "pt-BR" and "pt_BR" both become "pt". */
export function normalizeLocale(locale: string): string {
	return locale.toLowerCase().replace(/_/g, "-").split("-")[0];
}

/** The first of `preferences` that this plugin ships, else English. */
export function systemLocale(preferences: readonly (string | undefined)[], available: readonly string[]): string {
	for (const p of preferences) {
		if (!p) continue;
		const locale = normalizeLocale(p);
		if (available.includes(locale)) return locale;
	}
	return DEFAULT_LOCALE;
}

/**
 * `choice` is the setting: "tasknotes" (follow TaskNotes, the default), "system", or a language code.
 * `taskNotesChoice` is what TaskNotes reports (its current language, or its own setting), or undefined.
 */
export function resolveLocale(
	choice: string,
	taskNotesChoice: string | undefined,
	preferences: readonly (string | undefined)[],
	available: readonly string[],
): string {
	const pick = (c: string) => (c === "system" ? systemLocale(preferences, available) : normalizeLocale(c));
	const wanted = choice === "tasknotes" ? pick(taskNotesChoice || "system") : pick(choice);
	return available.includes(wanted) ? wanted : DEFAULT_LOCALE;
}
