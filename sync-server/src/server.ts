import { Server } from "@hocuspocus/server";
import { NextcloudAuth } from "./extensions/NextcloudAuth.js";
import { NextcloudPersistence } from "./extensions/NextcloudPersistence.js";
import { InternalBundleClient } from "./lib/internalBundleClient.js";

const port = Number(process.env.PORT ?? 1234);
const secret = process.env.NEXTNOTES_SHARED_SECRET;
const nextcloudUrl = process.env.NEXTCLOUD_INTERNAL_URL;

if (!secret) {
	throw new Error("NEXTNOTES_SHARED_SECRET is required");
}
if (!nextcloudUrl) {
	throw new Error("NEXTCLOUD_INTERNAL_URL is required");
}

const bundleClient = new InternalBundleClient(nextcloudUrl, secret);
const recheckIntervalMs = Number(process.env.NEXTNOTES_RECHECK_INTERVAL_MS ?? 5 * 60_000);

Server.configure({
	port,
	// Idle debounce (fires ~10s after edits stop) with a ceiling (forces a
	// checkpoint at least every 60s during a long continuous session) -
	// bounds Nextcloud's per-file version churn to a handful of versions
	// per active editing session rather than one per keystroke. Hocuspocus
	// also flushes this on last-disconnect before unloading a document.
	debounce: 10_000,
	maxDebounce: 60_000,
	extensions: [new NextcloudAuth(secret, bundleClient, recheckIntervalMs), new NextcloudPersistence(bundleClient)],
}).listen();
