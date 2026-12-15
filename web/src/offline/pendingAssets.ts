import { localDb } from "./db";

/**
 * Images/files added while offline: the file is kept in IndexedDB and the
 * note's node points at it with a "nn-pending:<key>" src until the outbox
 * uploads it and rewrites the src to the real asset URL (App.replayUpload).
 * Collaborators never see a pending src for long - it only exists in
 * documents edited offline, which reach others after the upload anyway.
 */
export const PENDING_PREFIX = "nn-pending:";

export function isPendingSrc(src: string | null | undefined): boolean {
	return typeof src === "string" && src.startsWith(PENDING_PREFIX);
}

export function pendingKey(src: string): string {
	return src.slice(PENDING_PREFIX.length);
}

export async function storePendingAsset(file: File): Promise<string> {
	const key = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
	await localDb.put("blobs", file, key);
	return `${PENDING_PREFIX}${key}`;
}

export function pendingBlob(key: string): Promise<Blob | undefined> {
	return localDb.get<Blob>("blobs", key).catch(() => undefined);
}

export function deletePendingAsset(key: string): Promise<unknown> {
	return localDb.delete("blobs", key).catch(() => undefined);
}

const objectUrls = new Map<string, string>();

/** Calls `apply` with a URL the browser can display for `src`: the src
 * itself, or - for a pending file - an object URL of the local copy. */
export function resolveDisplaySrc(src: string, apply: (url: string) => void): void {
	if (!isPendingSrc(src)) {
		apply(src);
		return;
	}
	const cached = objectUrls.get(src);
	if (cached) {
		apply(cached);
		return;
	}
	void pendingBlob(pendingKey(src)).then((blob) => {
		if (blob) {
			const url = URL.createObjectURL(blob);
			objectUrls.set(src, url);
			apply(url);
		}
	});
}

/** Lets the app know the outbox changed outside of it (e.g. a paste). */
export function notifyOutboxChanged(): void {
	window.dispatchEvent(new CustomEvent("nn-outbox-changed"));
}
