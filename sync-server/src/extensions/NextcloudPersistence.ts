import type { Extension, onLoadDocumentPayload, onStoreDocumentPayload } from "@hocuspocus/server";
import * as Y from "yjs";
import { yDocToProsemirrorJSON } from "y-prosemirror";
import { getSchema } from "@tiptap/core";
import { createExtensions, YJS_CONTENT_FIELD } from "@nextnotes/shared";
import { fileIdFromDocumentName } from "../lib/documentName.js";
import { seedUpdate } from "../lib/seed.js";
import type { InternalBundleClient } from "../lib/internalBundleClient.js";

// The plain (non-interactive) schema is exactly right here: this is pure
// JSON <-> Y.Doc conversion, no DOM/NodeView involved.
const schema = getSchema(createExtensions());

/**
 * Cold start: seeds a newly-loaded Y.Doc from the note's existing crdt.bin
 * if one exists, or from content.json on a note that's never been
 * collaboratively edited before (no forced migration step needed either
 * way).
 *
 * Checkpointing itself is Hocuspocus's built-in debounce/maxDebounce
 * mechanism (configured in server.ts) calling onStoreDocument - not
 * hand-rolled here - which also flushes on last-disconnect before
 * unloading a document.
 */
export class NextcloudPersistence implements Extension {
	constructor(private readonly client: InternalBundleClient) {}

	async onLoadDocument(data: onLoadDocumentPayload): Promise<void> {
		const fileId = fileIdFromDocumentName(data.documentName);
		const uid = this.requireUid(data.context, data.documentName);

		const bundle = await this.client.fetchBundle(fileId, uid);

		if (bundle.crdtBase64) {
			Y.applyUpdate(data.document, Buffer.from(bundle.crdtBase64, "base64"));
			return;
		}

		// Deterministic, so overlapping seeds of the same note merge into one (see seed.ts).
		Y.applyUpdate(data.document, seedUpdate(schema, bundle.contentJson));
	}

	/**
	 * This runs off Hocuspocus's own debounce timer, not inside the
	 * request/response chain the way onAuthenticate's failures are - so an
	 * uncaught rejection here doesn't get caught by anything upstream and
	 * crashes the whole process, taking down every other note's live
	 * connections with it (confirmed the hard way: a transient
	 * NotPermittedException here once took the entire server down).
	 * A failed checkpoint is logged and simply retried on the next debounce
	 * tick, never thrown - the crash blast radius is categorically worse
	 * than a delayed save.
	 */
	async onStoreDocument(data: onStoreDocumentPayload): Promise<void> {
		try {
			const fileId = fileIdFromDocumentName(data.documentName);
			const uid = this.requireUid(data.context, data.documentName);

			const crdtBase64 = Buffer.from(Y.encodeStateAsUpdate(data.document)).toString("base64");
			const contentJson = yDocToProsemirrorJSON(data.document, YJS_CONTENT_FIELD);

			await this.client.storeBundle(fileId, uid, { contentJson, crdtBase64 });
		} catch (error) {
			console.error(`[onStoreDocument] checkpoint failed for ${data.documentName}, will retry on the next debounce tick:`, error);
		}
	}

	private requireUid(context: unknown, documentName: string): string {
		const uid = (context as { uid?: string } | undefined)?.uid;
		if (!uid) {
			throw new Error(`${documentName}: missing uid in hook context (NextcloudAuth should have set this)`);
		}
		return uid;
	}
}
