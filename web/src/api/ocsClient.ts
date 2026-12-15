import { NetworkError, reportNetworkFailure, reportNetworkSuccess } from "../offline/connectivity";
export const OCS_BASE = "/ocs/v2.php/apps/nextnotes/api/v1";

export function buildOcsUrl(path: string): string {
	const full = `${OCS_BASE}${path}`;
	return window.OC?.generateUrl ? window.OC.generateUrl(full) : full;
}

/**
 * OCS-APIRequest: true is what lets our OCSController-based endpoints skip
 * the per-request CSRF token a plain Controller route would otherwise
 * require, regardless of auth method - see NoteApiController's docblock.
 */
/**
 * How long a request may take before the server counts as unreachable. On
 * a very weak connection requests neither succeed nor fail for minutes;
 * giving up turns that into the offline mode (local copies + outbox)
 * instead of a UI waiting on the network.
 */
export const DEFAULT_TIMEOUT_MS = 20_000;

export async function ocsFetch<T>(path: string, init: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
	const separator = path.includes("?") ? "&" : "?";
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		let res: Response;
		try {
			res = await fetch(`${buildOcsUrl(path)}${separator}format=json`, {
				...init,
				signal: controller.signal,
				credentials: "same-origin",
				headers: {
					"OCS-APIRequest": "true",
					...init.headers,
				},
			});
		} catch {
			// fetch() only rejects when no response arrived at all (or it timed out).
			reportNetworkFailure();
			throw new NetworkError();
		}
		reportNetworkSuccess();
		if (!res.ok) {
			throw new Error(`NextNotes API ${path} failed: ${res.status}`);
		}
		let body: { ocs: { data: T } };
		try {
			body = (await res.json()) as { ocs: { data: T } };
		} catch (error) {
			// The body stalled past the timeout.
			if (controller.signal.aborted) {
				reportNetworkFailure();
				throw new NetworkError();
			}
			throw error;
		}
		return body.ocs.data;
	} finally {
		clearTimeout(timer);
	}
}
