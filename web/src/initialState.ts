/**
 * Reads a value Nextcloud's IInitialState put into the page: a hidden
 * input #initial-state-<app>-<key> holding base64 of the JSON. Our own
 * few lines rather than @nextcloud/initial-state, whose GPL licence
 * would otherwise travel into the App Store builds of the native apps
 * (this module is part of their bundle through host.ts).
 */
export function loadState<T>(app: string, key: string, fallback?: T): T {
	const element = document.querySelector<HTMLInputElement>(`#initial-state-${app}-${key}`);
	if (element === null) {
		if (fallback !== undefined) {
			return fallback;
		}
		throw new Error(`Could not find initial state ${key} of ${app}`);
	}
	try {
		return JSON.parse(atob(element.value)) as T;
	} catch {
		throw new Error(`Could not parse initial state ${key} of ${app}`);
	}
}
