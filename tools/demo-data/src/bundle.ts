import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getSchema } from "@tiptap/core";
import * as Y from "yjs";
import { prosemirrorJSONToYDoc } from "y-prosemirror";
import { createExtensions, YJS_CONTENT_FIELD } from "@nextnotes/shared";
import { notebooks, notes, titleAndExcerpt, type Lang } from "./notes.js";

/**
 * Writes the demo library the Apple apps ship (apps/apple/Resources/demo/
 * demo-<lang>.json, read by DemoBackend.swift): notebooks, notes with
 * their document and Yjs state, and every image, drawing and attachment
 * the notes refer to. Run with `pnpm --filter @nextnotes/demo-data bundle`
 * after changing the demo content; the result is checked in.
 */
const schema = getSchema(createExtensions());
const OCS = "/ocs/v2.php/apps/nextnotes/api/v1";
const out = join(dirname(fileURLToPath(import.meta.url)), "../../../apps/apple/Resources/demo");
mkdirSync(out, { recursive: true });

interface BundledAsset {
	fileId: number;
	kind: "asset" | "shapes" | "attachment";
	assetId: string;
	mimeType: string;
	base64: string;
}

for (const lang of ["en", "de"] as Lang[]) {
	const assets: BundledAsset[] = [];
	const bundled = notes(lang).map((note, index) => {
		const fileId = 1001 + index;
		const store = (kind: BundledAsset["kind"], assetId: string, mimeType: string, data: string): string => {
			assets.push({ fileId, kind, assetId, mimeType, base64: Buffer.from(data, "utf8").toString("base64") });
			return `${OCS}/notes/${fileId}/assets/${kind}/${encodeURIComponent(assetId)}`;
		};
		const content = note.build({
			image: (image) => store("asset", image.filename, "image/svg+xml", image.svg),
			// Stored the way the server names attachments: "<8 hex>-<name>".
			attachment: (file) => store("attachment", `d3m0da7a-${file.filename}`, file.mimeType, file.text),
			shapes: (key, shapes) => {
				store("shapes", `${key}.json`, "application/json", JSON.stringify({ shapes }));
				return `${key}.json`;
			},
		});
		const crdt = Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(schema, content, YJS_CONTENT_FIELD));
		return {
			fileId,
			...titleAndExcerpt(content),
			folder: note.folder,
			pinned: note.pinned ?? false,
			ageSeconds: note.ageHours * 3600,
			content,
			crdtBase64: Buffer.from(crdt).toString("base64"),
		};
	});
	const library = {
		notebooks: ["/Notes", ...notebooks(lang)].map((path) => ({
			name: path.split("/").pop(),
			path,
			parent: path === "/Notes" ? null : path.slice(0, path.lastIndexOf("/")),
		})),
		notes: bundled,
		assets,
	};
	const file = join(out, `demo-${lang}.json`);
	writeFileSync(file, JSON.stringify(library));
	console.log(`${file}: ${bundled.length} notes, ${assets.length} assets`);
}
