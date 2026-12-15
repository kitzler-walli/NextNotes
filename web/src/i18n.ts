import { de } from "./l10n/de";

/**
 * The UI's translations. English is written in the code and is the key:
 * t("New note") shows "New note", or its entry in l10n/de.ts when the
 * interface is German. A text without an entry stays English. Placeholders
 * are {name} and are filled from `vars`.
 *
 * Our own few lines rather than @nextcloud/l10n: this module is part of
 * the native apps' bundle, which must not carry GPL code (see
 * scripts/copy-native.mjs), and has no Nextcloud page to ask.
 * scripts/check-l10n.mjs keeps the dictionary and the code in step.
 */
export type Language = "en" | "de";
type Vars = Record<string, string | number>;

const dictionaries: Record<Exclude<Language, "en">, Record<string, string>> = { de };

let resolved: { language: Language; locale: string | undefined } | undefined;

function isGerman(tag: string | undefined | null): boolean {
	return !!tag && /^de([-_]|$)/i.test(tag);
}

function resolve(): { language: Language; locale: string | undefined } {
	if (resolved) {
		return resolved;
	}
	const html = typeof document === "undefined" ? undefined : document.documentElement;
	const browser = typeof navigator === "undefined" ? "" : navigator.language;
	// The native shells say which language the app runs in; a Nextcloud
	// page carries the user's language on <html lang>. The first one that
	// is known decides.
	const tag = [window.NextNotesHost?.language, html?.lang, browser].find((candidate) => !!candidate) ?? "en";
	const language: Language = isGerman(tag) ? "de" : "en";
	// Dates: English keeps the browser's own format, as before there were
	// translations. German uses the user's regional format when it is a
	// German one ("de_AT" on the Nextcloud page, or the browser's), so the
	// month and weekday names match the rest of the interface.
	let locale: string | undefined;
	if (language === "de") {
		const region = (html?.dataset.locale ?? "").replace(/_/g, "-");
		locale = isGerman(region) ? region : isGerman(browser) ? browser : "de";
		try {
			locale = new Intl.DateTimeFormat(locale).resolvedOptions().locale;
		} catch {
			locale = "de";
		}
	}
	resolved = { language, locale };
	return resolved;
}

export function currentLanguage(): Language {
	return resolve().language;
}

/** For Intl and toLocale*String(): undefined means the browser's own. */
export function locale(): string | undefined {
	return resolve().locale;
}

function fill(text: string, vars?: Vars): string {
	return vars ? text.replace(/\{(\w+)\}/g, (placeholder, name: string) => (name in vars ? String(vars[name]) : placeholder)) : text;
}

/**
 * `text` may end in "##context" when the same English word needs two
 * translations (t("Open##arrowhead") is an arrow head, t("Open") opens a
 * file). The marker never reaches the screen.
 */
export function t(text: string, vars?: Vars): string {
	const language = currentLanguage();
	const translated = language === "en" ? undefined : dictionaries[language][text];
	return fill(translated ?? text.replace(/##\w+$/, ""), vars);
}

/** One or many: n("{count} note", "{count} notes", 3). `count` is always
 * available as a placeholder. */
export function n(singular: string, plural: string, count: number, vars?: Vars): string {
	return t(count === 1 ? singular : plural, { count, ...vars });
}
