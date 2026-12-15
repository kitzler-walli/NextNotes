import { loadState } from "./initialState";

/**
 * What a native app shell (apps/apple, later Android) injects before the
 * UI loads - see WebAppView.swift's user script. In the native app the
 * page is served from a custom scheme whose handler proxies every
 * non-bundled path (the OCS API, note assets) to the server with the
 * account's app password, so relative URLs work unchanged and the web code
 * needs none of Nextcloud's page globals.
 */
export interface NativeHostConfig {
	platform: "ios" | "macos" | "android";
	/** Absolute server base URL, e.g. "https://cloud.example.com". */
	serverUrl: string;
	/** Absolute collaboration WebSocket URL (from GET /api/v1/config). */
	wsUrl: string;
	user: { uid: string; displayName: string };
	/** The app runs on sample notes kept in the app itself, without a
	 * server (apps/apple DemoBackend.swift) - there is no sync server. */
	demo?: boolean;
	/** The language the app itself runs in (BCP 47, e.g. "de") - the UI
	 * follows it rather than the web view's own guess (see i18n.ts). */
	language?: string;
}

interface NativeBridge {
	postMessage(message: unknown): void;
}

declare global {
	interface Window {
		NextNotesHost?: NativeHostConfig;
		webkit?: { messageHandlers?: { nextnotes?: NativeBridge } };
	}
}

function nativeConfig(): NativeHostConfig | undefined {
	return window.NextNotesHost;
}

/** "web" inside a Nextcloud page, otherwise the native platform. */
export function hostPlatform(): "web" | NativeHostConfig["platform"] {
	return nativeConfig()?.platform ?? "web";
}

/** Demo mode of the native apps: sample notes, no server, no live sync. */
export function isDemoHost(): boolean {
	return nativeConfig()?.demo === true;
}

export function isNativeHost(): boolean {
	return nativeConfig() !== undefined;
}

/**
 * The collaboration WebSocket URL. In a Nextcloud page it comes from
 * initial state (PageController/LoadViewerScript): a value starting with
 * "/" is a same-origin path behind the reverse proxy, a full ws(s):// URL
 * is used as-is.
 */
export function collabWsUrl(): string {
	const native = nativeConfig();
	if (native) {
		return native.wsUrl;
	}
	const url = loadState<string>("nextnotes", "collabWsUrl", "");
	if (!url) {
		throw new Error("collabWsUrl initial state is missing or empty - is NEXTNOTES_COLLAB_WS_URL configured?");
	}
	if (url.startsWith("/")) {
		const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
		return `${scheme}//${window.location.host}${url}`;
	}
	return url;
}

export function hostUser(): { uid: string; displayName: string } | null {
	const native = nativeConfig();
	if (native) {
		return native.user;
	}
	return window.OC?.getCurrentUser?.() ?? null;
}

/** A URL on the Nextcloud server itself (e.g. the Files app) - absolute in
 * the native app, where the page's own origin is the app bundle. */
export function serverPageUrl(path: string): string {
	const native = nativeConfig();
	if (native) {
		return `${native.serverUrl.replace(/\/$/, "")}/index.php${path}`;
	}
	return window.OC?.generateUrl ? window.OC.generateUrl(path) : path;
}

/** Opens a link outside the app: a new tab on the web, the system browser natively. */
export function openExternal(url: string): void {
	const bridge = window.webkit?.messageHandlers?.nextnotes;
	if (isNativeHost() && bridge) {
		bridge.postMessage({ type: "openExternal", url });
		return;
	}
	window.open(url, "_blank", "noopener");
}

/** Sends a message to the native shell, if there is one. */
export function postToHost(message: { type: string; [key: string]: unknown }): boolean {
	const bridge = window.webkit?.messageHandlers?.nextnotes;
	if (!bridge) {
		return false;
	}
	bridge.postMessage(message);
	return true;
}
