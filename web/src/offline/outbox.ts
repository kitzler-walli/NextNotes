import { localDb } from "./db";

/**
 * Changes made while offline, replayed in order once the server is
 * reachable again (see App.flushOutbox()). Note *content* never goes
 * through here - Yjs syncs that by itself when the provider reconnects;
 * this is only for the operations that are plain API calls.
 *
 * A note created offline has a temporary negative fileId until its
 * "createNote" op is replayed; later ops for it carry that temporary id
 * and are rewritten to the real one (see rewriteFileId()).
 */
export type OutboxOp =
	| { kind: "createNote"; tempId: number; path: string }
	| { kind: "moveNote"; fileId: number; folder: string }
	| { kind: "pinNote"; fileId: number; pinned: boolean }
	| { kind: "deleteNote"; fileId: number }
	| { kind: "createNotebook"; name: string; parent: string }
	| { kind: "renameNotebook"; path: string; newName: string }
	| { kind: "moveNotebook"; path: string; parent: string }
	| { kind: "deleteNotebook"; path: string }
	| { kind: "uploadAsset"; fileId: number; blobKey: string; filename: string; assetKind: "asset" | "attachment" };

export type QueuedOp = OutboxOp & { seq: number };

export const outbox = {
	async enqueue(op: OutboxOp): Promise<void> {
		// An editor still open on a note that has reached the server in the
		// meantime may queue ops under its temporary id.
		await localDb.put("outbox", "fileId" in op ? { ...op, fileId: resolveFileId(op.fileId) } : { ...op });
	},

	async all(): Promise<QueuedOp[]> {
		const ops = await localDb.getAll<QueuedOp>("outbox").catch(() => []);
		return ops.map(upgradeLegacyOp).sort((a, b) => a.seq - b.seq);
	},

	async remove(seq: number): Promise<void> {
		await localDb.delete("outbox", seq);
	},

	/** Points every queued op for a note created offline at its real id. */
	async rewriteFileId(tempId: number, fileId: number): Promise<void> {
		for (const op of await this.all()) {
			if ("fileId" in op && op.fileId === tempId) {
				await localDb.put("outbox", { ...op, fileId });
			}
		}
	},

	/** Drops every queued op for a note (e.g. an offline-created note that
	 * was deleted again before ever reaching the server). */
	async dropForNote(fileId: number): Promise<void> {
		for (const op of await this.all()) {
			if (("fileId" in op && op.fileId === fileId) || (op.kind === "createNote" && op.tempId === fileId)) {
				await this.remove(op.seq);
			}
		}
	},
};

/**
 * Notebook ops queued before notebooks could nest addressed a top-level
 * notebook by name only; they mean the same as its "/Notes/<name>" path.
 */
function upgradeLegacyOp(op: QueuedOp): QueuedOp {
	const legacy = op as QueuedOp & { name?: string; parent?: string; path?: string };
	switch (op.kind) {
		case "createNotebook":
			return legacy.parent ? op : { ...op, parent: "/Notes" };
		case "renameNotebook":
		case "deleteNotebook":
			return legacy.path || !legacy.name ? op : ({ ...op, path: `/Notes/${legacy.name}` } as QueuedOp);
		default:
			return op;
	}
}

const promotedIds = new Map<number, number>();

/** A note created offline now exists on the server under `fileId`. */
export function notePromoted(tempId: number, fileId: number): void {
	promotedIds.set(tempId, fileId);
}

/** The real id of a note created offline that has reached the server
 * since (an editor opened before that still knows it by its temporary
 * id), otherwise `fileId` itself. */
export function resolveFileId(fileId: number): number {
	return promotedIds.get(fileId) ?? fileId;
}

/** Temporary ids for notes created offline: negative, so they can never
 * collide with a real Nextcloud fileId. */
export function newTempFileId(): number {
	return -Date.now() - Math.floor(Math.random() * 1000);
}
