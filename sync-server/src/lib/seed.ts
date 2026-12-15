import * as Y from "yjs";
import { prosemirrorJSONToYXmlFragment } from "y-prosemirror";
import type { getSchema } from "@tiptap/core";
import { YJS_CONTENT_FIELD } from "@nextnotes/shared";

/**
 * Author id of every seeded Y.Doc. A note without crdt.bin (created empty,
 * or by the share extensions' import) is seeded from content.json on
 * load. With Yjs' usual random client id, two seeds of the same note -
 * e.g. the offline precache and the editor opening it while the first
 * seed's checkpoint is still being written - are two independent
 * insertions of the same text, and merging them duplicates the content.
 * Seeded with one fixed id, they are identical items (same ids), which Yjs
 * merges into one. That relies on content.json not changing before the
 * first crdt.bin is written - true, since only note creation writes
 * content without a crdt.bin.
 */
export const SEED_CLIENT_ID = 1;

/** The Yjs update that seeds a note's document from its content.json. */
export function seedUpdate(schema: ReturnType<typeof getSchema>, contentJson: unknown): Uint8Array {
	const doc = new Y.Doc();
	doc.clientID = SEED_CLIENT_ID;
	prosemirrorJSONToYXmlFragment(schema, contentJson as Record<string, unknown>, doc.getXmlFragment(YJS_CONTENT_FIELD));
	const update = Y.encodeStateAsUpdate(doc);
	doc.destroy();
	return update;
}
