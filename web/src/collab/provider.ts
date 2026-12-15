import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import type { IndexeddbPersistence } from "y-indexeddb";
import { collabApi, type CollabToken } from "../api/collabApi";
import { onConnectivityChange } from "../offline/connectivity";
import { notesApi } from "../api/notesApi";
import { isDemoHost } from "../host";
import { attachLocalCopy, base64ToBytes, docHasContent, getNoteMeta, mergeIntoLocalCopy, updateNoteMeta } from "../offline/docs";
import { collabWsUrl } from "./wsUrl";

/** Where the content an opened note shows came from first. */
export type ReadySource = "server" | "local";

export interface NoteCollabSession {
	document: Y.Doc;
	/** Null for a note created offline that doesn't exist on the server yet. */
	provider: HocuspocusProvider | null;
	/** Resolves once the initial Yjs state has synced from the server. */
	synced: Promise<void>;
	/** Resolves as soon as there is something to show: the offline copy on
	 * this device, or the server's state - whichever arrives first. Never
	 * resolves for a note that has neither (offline, never cached). */
	ready: Promise<ReadySource>;
	getPermission(): CollabToken["permission"];
	/** Fires whenever a (re)fetched token reports a different permission
	 * than before - e.g. the owner downgrades a share to read-only while
	 * you're connected. This is a UX nicety only: the server's own
	 * connection.readOnly enforcement (see NextcloudAuth) is what actually
	 * blocks a write, not this. */
	onPermissionChange(callback: (permission: CollabToken["permission"]) => void): void;
	/** A note created offline reached the server as `fileId` while open:
	 * sync this document there from now on, without reopening it. */
	promote(fileId: number): Promise<void>;
	destroy(): void;
}

/**
 * One Y.Doc per open note, persisted on this device (see offline/docs.ts)
 * and - for notes that exist on the server - synced through a
 * HocuspocusProvider. Edits made while offline land in the local copy and
 * are merged by Yjs when the provider reconnects.
 *
 * The provider fetches a fresh token on every (re)connect attempt - not
 * just once - since a token is only valid for ~60s (see
 * CollabTokenService) and a dropped connection reconnecting later needs a
 * new one.
 */
export function openNoteCollabSession(fileId: number): NoteCollabSession {
	const document = new Y.Doc();
	let permission: CollabToken["permission"] = "write";
	const permissionListeners: Array<(permission: CollabToken["permission"]) => void> = [];
	const setPermission = (next: CollabToken["permission"]) => {
		if (next !== permission) {
			permission = next;
			permissionListeners.forEach((callback) => callback(permission));
		}
	};

	let persistence: IndexeddbPersistence = attachLocalCopy(fileId, document);
	// The last known permission, so a read-only share stays read-only offline.
	void getNoteMeta(fileId).then((meta) => meta?.permission && setPermission(meta.permission));

	let resolveSynced!: () => void;
	const synced = new Promise<void>((resolve) => {
		resolveSynced = resolve;
	});

	const isServerNote = fileId > 0;
	// The note's id on the server - changes when a note created offline
	// gets there while open (see promote()).
	let serverId = fileId;
	const connect = (id: number) =>
		new HocuspocusProvider({
			url: collabWsUrl(),
			name: `note-${id}`,
			document,
			token: async () => {
				const result = await collabApi.fetchToken(id);
				setPermission(result.permission);
				void updateNoteMeta(id, { permission: result.permission });
				return result.token;
			},
			onSynced: () => {
				resolveSynced();
				void updateNoteMeta(id, { syncedAt: Math.floor(Date.now() / 1000) });
			},
		});
	// The demo has no sync server: the note's document comes from the demo
	// backend once, and edits stay in this device's copy.
	const demo = isDemoHost();
	let provider = isServerNote && !demo ? connect(fileId) : null;
	if (demo && isServerNote) {
		void notesApi
			.state(fileId)
			.then(async (state) => {
				await persistence.whenSynced;
				if (state.crdtBase64 && !docHasContent(document)) {
					Y.applyUpdate(document, base64ToBytes(state.crdtBase64), "precache");
				}
			})
			.catch(() => undefined)
			.finally(() => resolveSynced());
	}

	// Track edits the server hasn't acknowledged yet (see NoteMeta.dirty):
	// flagged on any local change, cleared once the provider has no
	// unsynced changes left while synced.
	let dirty = false;
	document.on("update", (_update: Uint8Array, origin: unknown) => {
		// Changes from the server, or from loading the local copy, aren't edits.
		if (origin === provider || origin === persistence || origin === "precache" || dirty || !provider) {
			return;
		}
		dirty = true;
		void updateNoteMeta(serverId, { dirty: true });
	});
	const clearDirtyIfSettled = () => {
		if (dirty && provider?.isSynced && !provider.hasUnsyncedChanges) {
			dirty = false;
			void updateNoteMeta(serverId, { dirty: false });
		}
	};
	provider?.on("unsyncedChanges", clearDirtyIfSettled);
	void synced.then(() => setTimeout(clearDirtyIfSettled, 1000));
	// Edits made offline in an earlier session count as unsynced until this
	// session has pushed them.
	void getNoteMeta(fileId).then((meta) => {
		if (meta?.dirty) {
			dirty = true;
			void synced.then(() => setTimeout(clearDirtyIfSettled, 1000));
		}
	});

	// Reconnect right away when the device comes back online, instead of
	// waiting out the provider's reconnect backoff (up to 30s).
	const stopWatching = onConnectivityChange((online) => {
		if (online && provider) {
			void provider.connect();
		}
	});

	const ready = new Promise<ReadySource>((resolve) => {
		void synced.then(() => resolve("server"));
		void persistence.whenSynced.then(() => {
			// A new note created on this device offline is "ready" even when
			// empty; a server note only once the local copy has content.
			if (!isServerNote || docHasContent(document)) {
				resolve("local");
			}
		});
	});

	return {
		document,
		get provider() {
			return provider;
		},
		synced,
		ready,
		getPermission: () => permission,
		onPermissionChange: (callback) => permissionListeners.push(callback),
		async promote(realId) {
			if (provider || demo) {
				return;
			}
			serverId = realId;
			// The server note was created from this document's history, so
			// syncing it is a no-op apart from what was typed since.
			const temporary = persistence;
			persistence = attachLocalCopy(realId, document);
			await persistence.whenSynced;
			await mergeIntoLocalCopy(realId, Y.encodeStateAsUpdate(document));
			await temporary.destroy();
			dirty = true;
			await updateNoteMeta(realId, { dirty: true });
			provider = connect(realId);
			provider.on("unsyncedChanges", clearDirtyIfSettled);
			void synced.then(() => setTimeout(clearDirtyIfSettled, 1000));
		},
		destroy() {
			stopWatching();
			provider?.destroy();
			void persistence.destroy();
		},
	};
}
