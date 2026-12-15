import { createHmac, timingSafeEqual } from "node:crypto";
import type { Extension, connectedPayload, onAuthenticatePayload } from "@hocuspocus/server";
import { documentNameFor, fileIdFromDocumentName } from "../lib/documentName.js";
import type { InternalBundleClient } from "../lib/internalBundleClient.js";

interface TokenPayload {
	uid: string;
	fileId: number;
	perm: "read" | "write";
	iat: number;
	exp: number;
}

function base64UrlDecode(input: string): string {
	const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
	return Buffer.from(padded, "base64").toString("utf8");
}

function verifyToken(token: string, secret: string): TokenPayload {
	const [payloadB64, signature] = token.split(".");
	if (!payloadB64 || !signature) {
		throw new Error("Malformed collab token");
	}

	const expectedSignature = createHmac("sha256", secret).update(payloadB64).digest("hex");
	const provided = Buffer.from(signature, "utf8");
	const expected = Buffer.from(expectedSignature, "utf8");
	if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
		throw new Error("Invalid collab token signature");
	}

	const payload = JSON.parse(base64UrlDecode(payloadB64)) as TokenPayload;
	if (payload.exp < Math.floor(Date.now() / 1000)) {
		throw new Error("Collab token expired");
	}
	return payload;
}

/**
 * Verifies the HMAC token issued by CollabTokenService (PHP) - see that
 * class's docblock for the shared token format/secret. Confirms the
 * token's fileId actually matches the document being requested, so a
 * token issued for one note can't be replayed against another.
 *
 * The token's own ~60s TTL only bounds the initial handshake, not how
 * long an already-authenticated connection stays open afterwards -
 * Hocuspocus doesn't re-run onAuthenticate on a live connection. So once
 * connected(), a periodic re-check against InternalBundleController's
 * permission endpoint is what actually catches a mid-session revocation
 * or downgrade: closes the connection if access is gone, or flips
 * connection.readOnly live if it's been downgraded to read-only.
 */
export class NextcloudAuth implements Extension {
	constructor(
		private readonly secret: string,
		private readonly bundleClient: InternalBundleClient,
		private readonly recheckIntervalMs = 5 * 60_000,
	) {}

	async onAuthenticate(data: onAuthenticatePayload): Promise<{ uid: string; fileId: number }> {
		const payload = verifyToken(data.token, this.secret);

		const expectedDocumentName = documentNameFor(payload.fileId);
		if (data.documentName !== expectedDocumentName) {
			throw new Error(`Collab token is for ${expectedDocumentName}, not ${data.documentName}`);
		}

		if (payload.perm !== "write") {
			data.connection.readOnly = true;
		}

		return { uid: payload.uid, fileId: payload.fileId };
	}

	async connected(data: connectedPayload): Promise<void> {
		const fileId = fileIdFromDocumentName(data.documentName);
		const uid = (data.context as { uid?: string }).uid;
		if (!uid) {
			return;
		}

		const connection = data.connectionInstance;
		const interval = setInterval(() => {
			this.bundleClient
				.checkPermission(fileId, uid)
				.then((permission) => {
					if (permission === null) {
						connection.close();
						return;
					}
					connection.readOnly = permission !== "write";
				})
				.catch(() => {
					// A transient failure to reach Nextcloud shouldn't kick an
					// otherwise-legitimate session - it'll just retry next tick.
				});
		}, this.recheckIntervalMs);

		connection.onClose(() => clearInterval(interval));
	}
}
