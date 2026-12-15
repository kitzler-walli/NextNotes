export interface BundleSnapshot {
	contentJson: Record<string, unknown>;
	crdtBase64: string | null;
}

/**
 * Talks to InternalBundleController (PHP) - the shared-secret header is
 * what that endpoint actually authenticates on, since there's no
 * Nextcloud user session for a backend service to present.
 */
export class InternalBundleClient {
	constructor(
		private readonly baseUrl: string,
		private readonly secret: string,
	) {}

	async fetchBundle(fileId: number, uid: string): Promise<BundleSnapshot> {
		const res = await fetch(`${this.baseUrl}/index.php/apps/nextnotes/internal/notes/${fileId}/bundle?uid=${encodeURIComponent(uid)}`, {
			headers: { "X-NextNotes-Secret": this.secret },
		});
		if (!res.ok) {
			throw new Error(`fetchBundle(${fileId}) failed: ${res.status}`);
		}
		return (await res.json()) as BundleSnapshot;
	}

	async storeBundle(fileId: number, uid: string, snapshot: BundleSnapshot): Promise<void> {
		const res = await fetch(`${this.baseUrl}/index.php/apps/nextnotes/internal/notes/${fileId}/bundle`, {
			method: "PUT",
			headers: {
				"X-NextNotes-Secret": this.secret,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ uid, ...snapshot }),
		});
		if (!res.ok) {
			throw new Error(`storeBundle(${fileId}) failed: ${res.status}`);
		}
	}

	/** null means uid no longer has any access to fileId (share revoked, etc). */
	async checkPermission(fileId: number, uid: string): Promise<"read" | "write" | null> {
		const res = await fetch(`${this.baseUrl}/index.php/apps/nextnotes/internal/notes/${fileId}/permission?uid=${encodeURIComponent(uid)}`, {
			headers: { "X-NextNotes-Secret": this.secret },
		});
		if (!res.ok) {
			throw new Error(`checkPermission(${fileId}) failed: ${res.status}`);
		}
		const body = (await res.json()) as { permission: "read" | "write" | null };
		return body.permission;
	}
}
