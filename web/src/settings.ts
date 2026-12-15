import type { SortOrder } from "./app/model";

/**
 * Per-browser display preferences (not note data) - localStorage is the
 * right place for these, same reasoning as the list column width already
 * persisted this way: a pure per-device UI preference that shouldn't be
 * synced as if it were content, and doesn't need a server round-trip.
 */
export interface Settings {
	/** Single-line rows without the preview text, for fitting more notes
	 * on screen at once. */
	compactList: boolean;
	sortOrder: SortOrder;
	/** Today / Yesterday / … section headings in the list (date sort only). */
	groupByDate: boolean;
}

const STORAGE_KEY = "nextnotes.settings";
const DEFAULTS: Settings = { compactList: false, sortOrder: "modified", groupByDate: true };

export function loadSettings(): Settings {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) {
			return { ...DEFAULTS };
		}
		return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Settings>) };
	} catch {
		return { ...DEFAULTS };
	}
}

export function saveSettings(settings: Settings): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
	} catch {
		// A private window or blocked storage shouldn't break the app -
		// just the persistence of this one preference across reloads.
	}
}
