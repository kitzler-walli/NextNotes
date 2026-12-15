import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { ADMIN_PASSWORD, ADMIN_USER, BOB_PASSWORD, BOB_USER } from "../global-setup";
import { test, expect } from "../fixtures";

// Changes made to notes outside NextNotes - in the Files app, over WebDAV,
// by a sync client - must reach the note list (Listener\NoteFileListener).
// Plain API/WebDAV requests as bob, no browser needed.

const OCS = "/ocs/v2.php/apps/nextnotes/api/v1";
const AUTH = { Authorization: "Basic " + Buffer.from(`${BOB_USER}:${BOB_PASSWORD}`).toString("base64") };
const DAV = `/remote.php/dav/files/${BOB_USER}`;

interface Note {
	fileId: number;
	title: string;
	folder: string;
}

async function notes(request: APIRequestContext): Promise<Note[]> {
	const res = await request.get(`${OCS}/notes?format=json`, { headers: { ...AUTH, "OCS-APIRequest": "true" } });
	expect(res.ok()).toBeTruthy();
	return ((await res.json()) as { ocs: { data: Note[] } }).ocs.data;
}

async function createNotebook(request: APIRequestContext, name: string): Promise<string> {
	const res = await request.post(`${OCS}/notebooks?format=json`, { headers: { ...AUTH, "OCS-APIRequest": "true" }, form: { name, parent: "/Notes" } });
	expect(res.status()).toBe(201);
	return `/Notes/${name}`;
}

/** A note with a real title, created the way the share extensions do. */
async function createNote(request: APIRequestContext, notebook: string, title: string): Promise<Note> {
	const res = await request.post(`${OCS}/notes/import?format=json`, {
		headers: { ...AUTH, "OCS-APIRequest": "true" },
		multipart: { path: notebook, text: title },
	});
	expect(res.status()).toBe(201);
	return ((await res.json()) as { ocs: { data: Note } }).ocs.data;
}

function dav(path: string): string {
	return DAV + path.split("/").map(encodeURIComponent).join("/");
}

async function davRequest(request: APIRequestContext, method: string, path: string, destination?: string): Promise<number> {
	const headers: Record<string, string> = { ...AUTH };
	if (destination) {
		headers.Destination = new URL(dav(destination), "http://localhost").pathname;
	}
	return (await request.fetch(dav(path), { method, headers })).status();
}

test("a note deleted in Files disappears from the note list", async ({ request }) => {
	const notebook = await createNotebook(request, `Sync delete ${Date.now()}`);
	const note = await createNote(request, notebook, `Delete me ${Date.now()}`);
	expect((await notes(request)).map((n) => n.fileId)).toContain(note.fileId);

	expect(await davRequest(request, "DELETE", `${notebook}/${note.title}.nnote`)).toBe(204);
	expect((await notes(request)).map((n) => n.fileId)).not.toContain(note.fileId);
	await davRequest(request, "DELETE", notebook);
});

test("moving a note or renaming its notebook in Files updates its notebook", async ({ request }) => {
	const stamp = Date.now();
	const from = await createNotebook(request, `Sync from ${stamp}`);
	const to = await createNotebook(request, `Sync to ${stamp}`);
	const note = await createNote(request, from, `Move me ${stamp}`);

	expect(await davRequest(request, "MOVE", `${from}/${note.title}.nnote`, `${to}/${note.title}.nnote`)).toBe(201);
	expect((await notes(request)).find((n) => n.fileId === note.fileId)?.folder).toBe(to);

	const renamed = `/Notes/Sync renamed ${stamp}`;
	expect(await davRequest(request, "MOVE", to, renamed)).toBe(201);
	expect((await notes(request)).find((n) => n.fileId === note.fileId)?.folder).toBe(renamed);

	await davRequest(request, "DELETE", from);
	await davRequest(request, "DELETE", renamed);
});

test("a notebook deleted in Files and restored from the trash comes back with its notes", async ({ request }) => {
	const name = `Sync trash ${Date.now()}`;
	const notebook = await createNotebook(request, name);
	const note = await createNote(request, notebook, `Restore me ${Date.now()}`);

	expect(await davRequest(request, "DELETE", notebook)).toBe(204);
	expect((await notes(request)).map((n) => n.fileId)).not.toContain(note.fileId);

	// The trash entry is "<name>.d<timestamp>"; restoring moves it to trashbin/.../restore/.
	const trash = await request.fetch(`/remote.php/dav/trashbin/${BOB_USER}/trash`, { method: "PROPFIND", headers: { ...AUTH, Depth: "1" } });
	const entry = [...(await trash.text()).matchAll(/<d:href>([^<]+)<\/d:href>/g)]
		.map((m) => decodeURIComponent(m[1]))
		.find((href) => href.includes(`/${name}.d`));
	expect(entry, "notebook in the trash").toBeTruthy();
	const restore = await request.fetch(entry!, {
		method: "MOVE",
		headers: { ...AUTH, Destination: `/remote.php/dav/trashbin/${BOB_USER}/restore/${encodeURIComponent(name)}` },
	});
	expect(restore.status()).toBe(201);
	expect((await notes(request)).find((n) => n.fileId === note.fileId)?.folder).toBe(notebook);
	await davRequest(request, "DELETE", notebook);
});

test("a note copied or uploaded in Files appears in the note list", async ({ request }) => {
	const notebook = await createNotebook(request, `Sync copy ${Date.now()}`);
	const note = await createNote(request, notebook, `Copy me ${Date.now()}`);
	const before = new Set((await notes(request)).map((n) => n.fileId));

	expect(await davRequest(request, "COPY", `${notebook}/${note.title}.nnote`, `${notebook}/Copy.nnote`)).toBe(201);
	const bundle = await (await request.get(dav(`${notebook}/${note.title}.nnote`), { headers: AUTH })).body();
	expect((await request.put(dav(`${notebook}/Uploaded.nnote`), { headers: AUTH, data: bundle })).status()).toBe(201);

	const added = (await notes(request)).filter((n) => !before.has(n.fileId) && n.folder === notebook);
	expect(added).toHaveLength(2);
	for (const copy of added) {
		expect(copy.title).toBe(note.title);
	}
	await davRequest(request, "DELETE", notebook);
});

test("a recipient removing a shared note from their files keeps the owner's note", async ({ request, baseURL }) => {
	const notebook = await createNotebook(request, `Sync share ${Date.now()}`);
	const note = await createNote(request, notebook, `Shared away ${Date.now()}`);
	const share = await request.post("/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json", {
		headers: { ...AUTH, "OCS-APIRequest": "true" },
		form: { path: `${notebook}/${note.title}.nnote`, shareType: "0", shareWith: ADMIN_USER, permissions: "19" },
	});
	expect(share.ok()).toBeTruthy();
	const target = ((await share.json()) as { ocs: { data: { file_target: string } } }).ocs.data.file_target;

	// For the recipient, deleting the shared file from their files is an
	// unshare. (Own context: this one carries bob's session cookie, which
	// Nextcloud would prefer over the admin's credentials.)
	const admin = await playwrightRequest.newContext({
		baseURL,
		extraHTTPHeaders: { Authorization: "Basic " + Buffer.from(`${ADMIN_USER}:${ADMIN_PASSWORD}`).toString("base64") },
	});
	const unshare = await admin.fetch(`/remote.php/dav/files/${ADMIN_USER}${target.split("/").map(encodeURIComponent).join("/")}`, { method: "DELETE" });
	expect(unshare.status()).toBe(204);
	await admin.dispose();

	expect((await notes(request)).find((n) => n.fileId === note.fileId)?.folder).toBe(notebook);
	await davRequest(request, "DELETE", notebook);
});

