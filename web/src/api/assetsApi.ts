import type { ShapesDocument } from "@nextnotes/shared";
import { buildOcsUrl } from "./ocsClient";
import { NetworkError, reportNetworkFailure, reportNetworkSuccess } from "../offline/connectivity";
import { isNativeHost } from "../host";

export type AssetKind = "asset" | "shapes" | "attachment";

/** The server refused the file for its size (413). `maxBytes` is its
 * per-file limit when the server said so (a proxy's 413 doesn't). */
export class UploadTooLargeError extends Error {
	constructor(
		readonly size: number,
		readonly maxBytes: number | null,
	) {
		super("Upload too large");
	}
}

export interface UploadedAsset {
	assetId: string;
	kind: AssetKind;
}

/**
 * A filename as a multipart part header may carry it: the escaping the
 * WHATWG spec (and so every browser's own FormData) uses - a line break
 * in any spelling becomes CRLF, percent-encoded, and a quote %22.
 */
function escapePartFilename(filename: string): string {
	return filename.replace(/\r\n|\r|\n/g, "%0D%0A").replace(/"/g, "%22");
}

/**
 * The upload as multipart/form-data bytes we assembled ourselves.
 *
 * In the native app the page is served by a WKWebView scheme handler
 * (apps/apple AppSchemeHandler), and WebKit never hands such a handler a
 * request body that contains a Blob or File - blob-backed bodies are
 * resolved in the network process, which a scheme handler bypasses. A
 * FormData upload therefore reached the native shell with *no body at
 * all*, and the server answered 400 "no file uploaded". A plain
 * ArrayBuffer body does come through intact, so natively we do what the
 * browser would have done and send the multipart bytes ourselves.
 */
async function buildMultipartUpload(blob: Blob, filename: string, kind: AssetKind): Promise<{ body: ArrayBuffer; contentType: string }> {
	const boundary = `----NextNotesFormBoundary${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
	const encoder = new TextEncoder();
	const head = encoder.encode(
		`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${escapePartFilename(filename)}"\r\n` +
			`Content-Type: ${blob.type || "application/octet-stream"}\r\n\r\n`,
	);
	const tail = encoder.encode(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="kind"\r\n\r\n${kind}\r\n--${boundary}--\r\n`);
	const bytes = new Uint8Array(await blob.arrayBuffer());
	const body = new Uint8Array(head.length + bytes.length + tail.length);
	body.set(head, 0);
	body.set(bytes, head.length);
	body.set(tail, head.length + bytes.length);
	return { body: body.buffer, contentType: `multipart/form-data; boundary=${boundary}` };
}

/**
 * Uses fetch()/FormData directly rather than ocsFetch(): uploads are
 * multipart, not JSON, and downloads (assetUrl) are read via a plain <img
 * src>/fetch, not the OCS JSON envelope.
 */
export const assetsApi = {
	async upload(fileId: number, blob: Blob, filename: string, kind: AssetKind = "asset"): Promise<UploadedAsset> {
		let requestBody: FormData | ArrayBuffer;
		const headers: Record<string, string> = { "OCS-APIRequest": "true" };
		if (isNativeHost()) {
			// See buildMultipartUpload(): a Blob in the body would be lost.
			const multipart = await buildMultipartUpload(blob, filename, kind);
			requestBody = multipart.body;
			headers["Content-Type"] = multipart.contentType;
		} else {
			const form = new FormData();
			form.append("file", blob, filename);
			form.append("kind", kind);
			requestBody = form;
		}

		let res: Response;
		try {
			res = await fetch(`${buildOcsUrl(`/notes/${fileId}/assets`)}?format=json`, {
				method: "POST",
				credentials: "same-origin",
				headers,
				body: requestBody,
			});
		} catch {
			reportNetworkFailure();
			throw new NetworkError();
		}
		reportNetworkSuccess();
		if (res.status === 413) {
			const body = (await res.json().catch(() => null)) as { ocs?: { data?: { maxBytes?: number | null } } } | null;
			throw new UploadTooLargeError(blob.size, body?.ocs?.data?.maxBytes ?? null);
		}
		if (!res.ok) {
			throw new Error(`Asset upload failed: ${res.status}`);
		}
		const body = (await res.json()) as { ocs: { data: UploadedAsset } };
		return body.ocs.data;
	},

	assetUrl(fileId: number, kind: AssetKind, assetId: string): string {
		return buildOcsUrl(`/notes/${fileId}/assets/${kind}/${assetId}`);
	},

	async getShapes(fileId: number, assetId: string): Promise<ShapesDocument> {
		const res = await fetch(this.assetUrl(fileId, "shapes", assetId), { credentials: "same-origin" });
		if (!res.ok) {
			throw new Error(`Shapes fetch failed: ${res.status}`);
		}
		return (await res.json()) as ShapesDocument;
	},
};
