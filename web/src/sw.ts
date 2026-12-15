/**
 * NextNotes service worker - makes the web app start and work offline and
 * installable as an app (Android, Windows, Linux, ChromeOS, macOS Chrome).
 * Registered as /index.php/apps/nextnotes/sw.js (PageController::
 * serviceWorker) with the app page's URL as scope - see pwa.ts.
 *
 * Note *data* offline is handled by the app itself (offline/*: IndexedDB
 * note copies, outbox); this only keeps the app shell and note assets
 * loadable:
 * - the app page: network first, cached copy when offline;
 * - NextNotes' own bundles: network first (their URLs don't change per
 *   build, so a cache-first copy could go stale);
 * - Nextcloud's scripts/styles/fonts/icons: stale-while-revalidate;
 * - note images/attachments/drawings (immutable asset ids): cache first;
 * - everything else (API calls, polling): straight to the network.
 */

// Typed loosely on purpose: the web package compiles against the DOM lib,
// and pulling in the WebWorker lib alongside it clashes.
interface FetchEventLike extends Event {
	request: Request;
	respondWith(response: Promise<Response>): void;
	waitUntil(promise: Promise<unknown>): void;
}

const sw = self as unknown as {
	addEventListener(type: "install" | "activate", listener: (event: Event & { waitUntil(p: Promise<unknown>): void }) => void): void;
	addEventListener(type: "fetch", listener: (event: FetchEventLike) => void): void;
	skipWaiting(): Promise<void>;
	clients: { claim(): Promise<void> };
	registration: { scope: string };
	location: Location;
};

const SHELL_CACHE = "nextnotes-shell-v1";
const ASSET_CACHE = "nextnotes-assets-v1";
const NOTE_ASSET_PATH = /\/apps\/nextnotes\/api\/v1\/notes\/\d+\/assets\/(asset|shapes|attachment)\//;
const OWN_BUNDLE_PATH = /\/apps\/nextnotes\/js\//;
const STATIC_DESTINATIONS = new Set(["script", "style", "font", "image", "manifest"]);

sw.addEventListener("install", (event) => {
	event.waitUntil(sw.skipWaiting());
});

sw.addEventListener("activate", (event) => {
	event.waitUntil(
		(async () => {
			const keep = new Set([SHELL_CACHE, ASSET_CACHE]);
			for (const key of await caches.keys()) {
				if (key.startsWith("nextnotes-") && !keep.has(key)) {
					await caches.delete(key);
				}
			}
			await sw.clients.claim();
		})(),
	);
});

/** Only store complete, successful, non-redirected responses - never a
 * login page someone got redirected to, or a partial range response. */
function cacheable(response: Response): boolean {
	return response.ok && response.status === 200 && !response.redirected && response.type === "basic";
}

async function networkFirst(request: Request, cacheName: string, cacheKey: Request | string = request): Promise<Response> {
	const cache = await caches.open(cacheName);
	try {
		const response = await fetch(request);
		if (cacheable(response)) {
			await cache.put(cacheKey, response.clone());
		}
		return response;
	} catch (error) {
		const cached = await cache.match(cacheKey);
		if (cached) {
			return cached;
		}
		throw error;
	}
}

async function cacheFirst(request: Request, cacheName: string): Promise<Response> {
	const cache = await caches.open(cacheName);
	const cached = await cache.match(request);
	if (cached) {
		return cached;
	}
	const response = await fetch(request);
	if (cacheable(response)) {
		await cache.put(request, response.clone());
	}
	return response;
}

async function staleWhileRevalidate(request: Request, cacheName: string, event: FetchEventLike): Promise<Response> {
	const cache = await caches.open(cacheName);
	const cached = await cache.match(request);
	const refresh = fetch(request).then(async (response) => {
		if (cacheable(response)) {
			await cache.put(request, response.clone());
		}
		return response;
	});
	if (cached) {
		event.waitUntil(refresh.catch(() => undefined));
		return cached;
	}
	return refresh;
}

sw.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET") {
		return;
	}
	const url = new URL(request.url);
	if (url.origin !== sw.location.origin) {
		return;
	}

	// The app page itself - one cached copy regardless of the #note hash
	// or query string, so any deep link opens offline.
	if (request.mode === "navigate") {
		if (url.href.startsWith(sw.registration.scope)) {
			event.respondWith(networkFirst(request, SHELL_CACHE, sw.registration.scope));
		}
		return;
	}

	if (NOTE_ASSET_PATH.test(url.pathname)) {
		event.respondWith(cacheFirst(request, ASSET_CACHE));
		return;
	}
	if (OWN_BUNDLE_PATH.test(url.pathname)) {
		event.respondWith(networkFirst(request, SHELL_CACHE));
		return;
	}
	if (STATIC_DESTINATIONS.has(request.destination)) {
		event.respondWith(staleWhileRevalidate(request, SHELL_CACHE, event));
	}
});
