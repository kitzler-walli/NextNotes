import { isNativeHost } from "./host";

/** Chrome/Edge's install offer (not in the DOM lib typings). */
interface BeforeInstallPromptEvent extends Event {
	prompt(): Promise<void>;
	userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let installPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();

/**
 * Registers the service worker (see sw.ts) that lets the app start
 * offline and be installed. Only inside a Nextcloud page - the native apps
 * serve the UI from the app bundle and cache assets themselves.
 */
export function registerServiceWorker(): void {
	if (!("serviceWorker" in navigator) || isNativeHost() || !window.OC?.generateUrl) {
		return;
	}
	// The script always goes through index.php: with pretty URLs, a web
	// server treats /apps/nextnotes/sw.js as a missing static file - Apache
	// still runs Nextcloud via its 404 error document, but keeps the 404,
	// and browsers only accept a worker script served with 200. The scope
	// stays the app page's own URL (allowed by the Service-Worker-Allowed
	// header, see PageController::serviceWorker).
	const webroot = window.OC.generateUrl("/").replace(/(\/index\.php)?\/$/, "");
	const script = `${webroot}/index.php/apps/nextnotes/sw.js`;
	const scope = window.OC.generateUrl("/apps/nextnotes/");
	navigator.serviceWorker.register(script, { scope }).catch(() => {
		// Offline start just won't be available - the app itself still works.
	});
}

window.addEventListener("beforeinstallprompt", (event) => {
	// Offer installing from Display settings instead of the browser's own
	// banner, which pops up at an arbitrary moment.
	event.preventDefault();
	installPrompt = event as BeforeInstallPromptEvent;
	listeners.forEach((listener) => listener());
});

window.addEventListener("appinstalled", () => {
	installPrompt = null;
	listeners.forEach((listener) => listener());
});

export function canInstallApp(): boolean {
	return installPrompt !== null;
}

export async function installApp(): Promise<void> {
	const prompt = installPrompt;
	if (!prompt) {
		return;
	}
	await prompt.prompt();
	await prompt.userChoice.catch(() => undefined);
	installPrompt = null;
	listeners.forEach((listener) => listener());
}

export function onInstallAvailabilityChange(listener: () => void): void {
	listeners.add(listener);
}
