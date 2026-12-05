import { en } from "./locales/en";
import { pt } from "./locales/pt";
import { DEFAULT_LOCALE, NATIVE_NAMES, normalizeLocale } from "./resolve";

/** A message key, like "settings.account.heading". The English file is the source of truth. */
export type Key = keyof typeof en;
export type Params = Record<string, string | number>;

/** The catalogues this plugin ships. Add a language here and in locales/, typed as `Record<Key, string>`. */
const catalogues: Record<string, Record<Key, string>> = { en, pt };

export const AVAILABLE_LOCALES = Object.keys(catalogues);

let current = DEFAULT_LOCALE;

export function setLocale(locale: string) {
	const l = normalizeLocale(locale);
	current = l in catalogues ? l : DEFAULT_LOCALE;
}

export function getLocale(): string {
	return current;
}

export function nativeName(locale: string): string {
	return NATIVE_NAMES[locale] ?? locale;
}

function fill(text: string, params?: Params): string {
	return params ? text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m)) : text;
}

/** The text for `key` in the current language, with `{name}` filled from `params`. A missing key falls back to English. */
export function t(key: Key, params?: Params): string {
	return fill(catalogues[current]?.[key] ?? en[key], params);
}

/** English always. For text that scripts and agents read (the automation API), which is never translated. */
export function tEn(key: Key, params?: Params): string {
	return fill(en[key], params);
}

/** The one-or-many form of a counted message: "key.one" for 1, else "key.other". Both keys must exist. */
export function tCount(key: string, count: number, params?: Params): string {
	return t(`${key}.${count === 1 ? "one" : "other"}` as Key, { count, ...params });
}

export function tCountEn(key: string, count: number, params?: Params): string {
	return tEn(`${key}.${count === 1 ? "one" : "other"}` as Key, { count, ...params });
}
