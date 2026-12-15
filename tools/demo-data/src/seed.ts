import { NextNotesClient } from "../../apple-notes-import/src/nextcloudApi.js";
import { notebooks, notes, type Lang } from "./notes.js";

/**
 * Puts the demo notes into a real server, through the same API as the
 * apps - for screenshots and for trying a fresh installation:
 *
 *   pnpm --filter @nextnotes/demo-data seed -- --url https://cloud.example.com --user demo --password <app password> [--lang de]
 *
 * Meant for an empty account: it only adds notes.
 */
function option(name: string, fallback?: string): string {
	const index = process.argv.indexOf(`--${name}`);
	const value = index >= 0 ? process.argv[index + 1] : fallback;
	if (!value) {
		console.error(`Missing --${name}`);
		process.exit(1);
	}
	return value;
}

const url = option("url").replace(/\/$/, "");
const user = option("user");
const password = option("password");
const lang = option("lang", "en") as Lang;
const client = new NextNotesClient({ url, user, password });

await client.notebooks();
for (const path of notebooks(lang)) {
	await client.ensureNotebook(path);
}

// Oldest first, so the list's "date edited" order matches the demo's.
for (const note of [...notes(lang, "server")].sort((a, b) => b.ageHours - a.ageHours)) {
	const fileId = await client.createNote(note.folder);
	// The document is built once the uploads have their URLs; build() runs
	// synchronously, so the uploads are collected first.
	const pending: { key: string; upload: Parameters<NextNotesClient["upload"]>[1] }[] = [];
	const placeholder = (key: string) => `demo-upload:${key}`;
	const draft = note.build({
		image: (image) => {
			pending.push({ key: image.filename, upload: { kind: "asset", filename: image.filename, mimeType: "image/svg+xml", data: Buffer.from(image.svg) } });
			return placeholder(image.filename);
		},
		attachment: (file) => {
			pending.push({ key: file.filename, upload: { kind: "attachment", filename: file.filename, mimeType: file.mimeType, data: Buffer.from(file.text) } });
			return placeholder(file.filename);
		},
		shapes: (key, shapes) => {
			pending.push({ key: `shapes:${key}`, upload: { kind: "shapes" as never, filename: "shapes.json", mimeType: "application/json", data: Buffer.from(JSON.stringify({ shapes })) } });
			return placeholder(`shapes:${key}`);
		},
	});
	const stored = new Map<string, string>();
	for (const { key, upload } of pending) {
		const assetUrl = await client.upload(fileId, upload);
		// A drawing is referred to by its id, everything else by its URL.
		stored.set(placeholder(key), key.startsWith("shapes:") ? decodeURIComponent(assetUrl.split("/").pop() ?? "") : assetUrl);
	}
	const content = JSON.parse(JSON.stringify(draft), (_key, value: unknown) => (typeof value === "string" && stored.has(value) ? stored.get(value) : value));
	const modifiedAt = new Date(Date.now() - note.ageHours * 3600_000);
	const { title } = await client.setContent(fileId, content, { modifiedAt, createdAt: modifiedAt });
	if (note.pinned) {
		const res = await fetch(`${url}/ocs/v2.php/apps/nextnotes/api/v1/notes/${fileId}/pin?format=json`, {
			method: "PUT",
			headers: { Authorization: "Basic " + Buffer.from(`${user}:${password}`).toString("base64"), "OCS-APIRequest": "true" },
			body: new URLSearchParams({ pinned: "1" }),
		});
		if (!res.ok) {
			throw new Error(`Pinning "${title}" failed: HTTP ${res.status}`);
		}
	}
	console.log(`${note.folder}/${title}`);
}
