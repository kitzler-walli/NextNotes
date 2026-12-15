import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from "y-prosemirror";
import { createExtensions, YJS_CONTENT_FIELD } from "@nextnotes/shared";
import { seedUpdate } from "./seed.js";

const schema = getSchema(createExtensions());
const content = {
	type: "doc",
	content: [
		{ type: "paragraph", content: [{ type: "text", text: "Shared from Safari" }] },
		{ type: "paragraph", content: [{ type: "text", text: "https://example.org" }] },
	],
};

/** What a client ends up with after receiving both seeds (its local copy + the server's). */
function merged(first: Uint8Array, second: Uint8Array) {
	const doc = new Y.Doc();
	Y.applyUpdate(doc, first);
	Y.applyUpdate(doc, second);
	return yDocToProsemirrorJSON(doc, YJS_CONTENT_FIELD);
}

test("two seeds with random client ids duplicate the note (the old behavior)", () => {
	const a = Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(schema, content, YJS_CONTENT_FIELD));
	const b = Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(schema, content, YJS_CONTENT_FIELD));
	assert.equal(merged(a, b).content.length, 4);
});

test("two deterministic seeds of the same note merge into one", () => {
	const result = merged(seedUpdate(schema, content), seedUpdate(schema, content));
	assert.deepEqual(result, content);
});

test("a seed merged with a later edit on top of the other seed keeps the edit once", () => {
	const editor = new Y.Doc();
	Y.applyUpdate(editor, seedUpdate(schema, content));
	editor.getXmlFragment(YJS_CONTENT_FIELD).insert(0, [new Y.XmlElement("paragraph")]);
	const result = merged(Y.encodeStateAsUpdate(editor), seedUpdate(schema, content));
	assert.equal(result.content.length, 3);
});
