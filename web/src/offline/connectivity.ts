/**
 * Whether the server is reachable, as far as the app can tell: the
 * browser's own online flag, refined by actual request outcomes (a
 * captive portal or a down server still reports navigator.onLine).
 */
let online = typeof navigator === "undefined" ? true : navigator.onLine;
const listeners = new Set<(online: boolean) => void>();

function set(value: boolean): void {
	if (value === online) {
		return;
	}
	online = value;
	for (const listener of listeners) {
		listener(online);
	}
}

window.addEventListener("online", () => set(true));
window.addEventListener("offline", () => set(false));

export function isOnline(): boolean {
	return online;
}

/** A request failed at the network level. */
export function reportNetworkFailure(): void {
	set(false);
}

/** A request reached the server. */
export function reportNetworkSuccess(): void {
	if (navigator.onLine) {
		set(true);
	}
}

export function onConnectivityChange(listener: (online: boolean) => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Thrown by the API clients when the server couldn't be reached at all -
 * as opposed to the server answering with an error. */
export class NetworkError extends Error {
	constructor(message = "The server couldn't be reached") {
		super(message);
		this.name = "NetworkError";
	}
}

export function isNetworkError(error: unknown): boolean {
	return error instanceof NetworkError;
}
