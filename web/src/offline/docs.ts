import * as Y from "yjs";
import { IndexeddbPersistence } from "y-indexeddb";
import { YJS_CONTENT_FIELD } from "@nextnotes/shared";
import { localDb, userScope } from "./db";

/**
 * Offline copies of notes: each note's Yjs document is persisted in its
 * own y-indexeddb database. The copy is only ever built from the
 * server's own Yjs history (crdt.bin via GET /notes/{id}/state, or a live
 * sync) - never re-created from content.json - so edits made offline
 * merge with the server's history instead of duplicating the note.
 */

export interface NoteMeta {
	fileId: number;
	/** Server updatedAt the local copy last caught up with. */
	syncedAt: number;
	permission?: "read" | "write";
	/** Edited on this device and not yet acknowledged by the server - pushed
	 * by App.pushUnsyncedNotes() once the connection is back, even if the
	 * note isn't opened again. */
	dirty?: boolean;
}

export function localDocName(fileId: number): string {
	return `nextnotes-${userScope()}-note-${fileId}`;
}

export function attachLocalCopy(fileId: number, doc: Y.Doc): IndexeddbPersistence {
	return new IndexeddbPersistence(localDocName(fileId), doc);
}

export function docHasContent(doc: Y.Doc): boolean {
	return doc.getXmlFragment(YJS_CONTENT_FIELD).length > 0;
}

export function getNoteMeta(fileId: number): Promise<NoteMeta | undefined> {
	return localDb.get<NoteMeta>("noteMeta", fileId).catch(() => undefined);
}

export async function updateNoteMeta(fileId: number, patch: Partial<NoteMeta>): Promise<void> {
	const current = (await getNoteMeta(fileId)) ?? { fileId, syncedAt: 0 };
	await localDb.put("noteMeta", { ...current, ...patch, fileId }, fileId).catch(() => undefined);
}

export async function unsyncedNoteIds(): Promise<number[]> {
	const all = await localDb.getAll<NoteMeta>("noteMeta").catch(() => []);
	return all.filter((meta) => meta.dirty && meta.fileId > 0).map((meta) => meta.fileId);
}

/** Reads a note's local copy as a Yjs update (for moving it to a new id). */
export async function readLocalCopy(fileId: number): Promise<Uint8Array | null> {
	const doc = new Y.Doc();
	const persistence = attachLocalCopy(fileId, doc);
	try {
		await persistence.whenSynced;
		return docHasContent(doc) ? Y.encodeStateAsUpdate(doc) : null;
	} finally {
		await persistence.destroy();
		doc.destroy();
	}
}

/** Merges a Yjs update into a note's local copy (idempotent). */
export async function mergeIntoLocalCopy(fileId: number, update: Uint8Array): Promise<void> {
	const doc = new Y.Doc();
	const persistence = attachLocalCopy(fileId, doc);
	try {
		await persistence.whenSynced;
		Y.applyUpdate(doc, update, "precache");
		// y-indexeddb writes updates asynchronously - give it a tick.
		await new Promise((resolve) => setTimeout(resolve, 0));
	} finally {
		await persistence.destroy();
		doc.destroy();
	}
}

export async function deleteLocalCopy(fileId: number): Promise<void> {
	const doc = new Y.Doc();
	const persistence = attachLocalCopy(fileId, doc);
	await persistence.clearData().catch(() => undefined);
	doc.destroy();
	await localDb.delete("noteMeta", fileId).catch(() => undefined);
}

export function base64ToBytes(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

export function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) {
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	}
	return btoa(binary);
}

/** Server URLs of every image/attachment/drawing a note references, read
 * from its Yjs document - for fetching them ahead of time (the service
 * worker keeps them for offline use). `shapesRef` holds a drawing's asset
 * id, turned into its URL by `shapesUrl`. */
export function assetUrlsInUpdate(update: Uint8Array, shapesUrl: (assetId: string) => string): string[] {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, update);
	const urls = new Set<string>();
	const visit = (node: Y.XmlFragment | Y.XmlElement) => {
		for (const child of node.toArray()) {
			if (child instanceof Y.XmlElement) {
				const src = child.getAttribute("src");
				if (typeof src === "string" && src.startsWith("/")) {
					urls.add(src);
				}
				const shapesRef = child.getAttribute("shapesRef");
				if (typeof shapesRef === "string" && shapesRef) {
					urls.add(shapesUrl(shapesRef));
				}
				visit(child);
			}
		}
	};
	visit(doc.getXmlFragment(YJS_CONTENT_FIELD));
	doc.destroy();
	return [...urls];
}
