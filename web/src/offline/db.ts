import { hostUser } from "../host";

/**
 * The app's own IndexedDB database - one per user, so two accounts on the
 * same browser/device never see each other's cached notes. Per-note Yjs
 * documents live in their own y-indexeddb databases (see docs.ts); this
 * one holds everything else:
 * - "kv": small keyed values (the cached lists snapshot, ...)
 * - "outbox": changes made offline, replayed in order (see outbox.ts)
 * - "noteMeta": per-note sync state (last synced, permission)
 * - "blobs": images/files added offline, until they're uploaded
 */
const STORES = ["kv", "outbox", "noteMeta", "blobs"] as const;
type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

export function userScope(): string {
	return hostUser()?.uid ?? "anonymous";
}

function openDb(): Promise<IDBDatabase> {
	if (!dbPromise) {
		dbPromise = new Promise((resolve, reject) => {
			const request = indexedDB.open(`nextnotes-${userScope()}`, 1);
			request.onupgradeneeded = () => {
				const db = request.result;
				for (const name of STORES) {
					if (!db.objectStoreNames.contains(name)) {
						db.createObjectStore(name, name === "outbox" ? { keyPath: "seq", autoIncrement: true } : undefined);
					}
				}
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		// A failed open (private mode, storage disabled) shouldn't poison
		// every later call - retry next time.
		dbPromise.catch(() => {
			dbPromise = null;
		});
	}
	return dbPromise;
}

function run<T>(store: StoreName, mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	return openDb().then(
		(db) =>
			new Promise<T>((resolve, reject) => {
				const tx = db.transaction(store, mode);
				const request = body(tx.objectStore(store));
				tx.oncomplete = () => resolve(request.result);
				tx.onerror = () => reject(tx.error);
				tx.onabort = () => reject(tx.error);
			}),
	);
}

export const localDb = {
	get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
		return run<T | undefined>(store, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
	},
	put(store: StoreName, value: unknown, key?: IDBValidKey): Promise<IDBValidKey> {
		return run(store, "readwrite", (s) => (key === undefined ? s.put(value) : s.put(value, key)));
	},
	delete(store: StoreName, key: IDBValidKey): Promise<undefined> {
		return run(store, "readwrite", (s) => s.delete(key));
	},
	getAll<T>(store: StoreName): Promise<T[]> {
		return run<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>);
	},
};
