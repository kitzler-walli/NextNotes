import { type Page, type APIRequestContext } from "@playwright/test";
import { bobStatePath } from "../global-setup";
import { test, expect, createNoteViaApi, deleteNoteViaApi, editorLocator, openNote, waitForCheckpointedText } from "../fixtures";

test.use({ storageState: bobStatePath });

const OCS = "/ocs/v2.php/apps/nextnotes/api/v1";

async function serverContent(request: APIRequestContext, fileId: number): Promise<string> {
	const res = await request.get(`${OCS}/notes/${fileId}?format=json`, { headers: { "OCS-APIRequest": "true" } });
	return JSON.stringify(((await res.json()) as { ocs: { data: { content: unknown } } }).ocs.data.content);
}

async function listNotes(request: APIRequestContext): Promise<Array<{ fileId: number; title: string; folder: string; pinned: boolean }>> {
	const res = await request.get(`${OCS}/notes?format=json`, { headers: { "OCS-APIRequest": "true" } });
	return ((await res.json()) as { ocs: { data: Array<{ fileId: number; title: string; folder: string; pinned: boolean }> } }).ocs.data;
}

/**
 * Opens the app and waits until its note list has arrived from the server
 * - what the tests below need before they cut the connection. The list is
 * recognised by a note made for this purpose, so the user needn't have
 * any notes of their own; the caller deletes it at the end.
 */
async function openAppWithLoadedList(page: Page): Promise<number> {
	const seeded = await createNoteViaApi(page.request, { title: "Already on the server" });
	await page.goto("/apps/nextnotes/");
	await expect(page.locator(`.nn-note-list-item[data-file-id="${seeded.fileId}"]`)).toBeVisible();
	return seeded.fileId;
}

/** Waits until this device holds an offline copy of the note (see offline/docs.ts). */
async function waitForOfflineCopy(page: Page, fileId: number): Promise<void> {
	await expect
		.poll(
			() =>
				page.evaluate(
					(id) =>
						new Promise<boolean>((resolve) => {
							const request = indexedDB.open("nextnotes-bob");
							request.onsuccess = () => {
								const tx = request.result.transaction("noteMeta", "readonly");
								const get = tx.objectStore("noteMeta").get(id);
								get.onsuccess = () => resolve(Boolean(get.result?.syncedAt));
								get.onerror = () => resolve(false);
							};
							request.onerror = () => resolve(false);
						}),
					fileId,
				),
			{ timeout: 20_000 },
		)
		.toBe(true);
}

test("edits made offline are kept and sync when back online", async ({ page, context }) => {
	const note = await createNoteViaApi(page.request, { title: "Offline edit" });
	await openNote(page, note.fileId);
	await editorLocator(page).fill("Offline edit base");
	await waitForCheckpointedText(page.request, note.fileId, "Offline edit base");

	await context.setOffline(true);
	await expect(page.locator(".nn-sync-status")).toContainText("Offline");
	await editorLocator(page).click();
	await page.keyboard.press("End");
	await page.keyboard.type(" plus typed offline");
	await expect(editorLocator(page)).toContainText("plus typed offline");

	await context.setOffline(false);
	await waitForCheckpointedText(page.request, note.fileId, "plus typed offline", 30_000);
	await expect(page.locator(".nn-sync-status")).toBeHidden();

	await deleteNoteViaApi(page.request, note.fileId);
});

test("a note never opened on this device can be read offline", async ({ page, context }) => {
	const note = await createNoteViaApi(page.request, { title: "Precached" });
	// Give it content through another tab, as if written on another device.
	const writer = await context.newPage();
	await openNote(writer, note.fileId);
	await editorLocator(writer).fill("Written elsewhere, readable offline");
	await waitForCheckpointedText(page.request, note.fileId, "readable offline");
	await writer.close();

	await page.goto("/apps/nextnotes/");
	await waitForOfflineCopy(page, note.fileId);

	await context.setOffline(true);
	await page.locator(`.nn-note-list-item[data-file-id="${note.fileId}"]`).click();
	await expect(editorLocator(page)).toContainText("Written elsewhere, readable offline");
	await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true");

	await context.setOffline(false);
	await deleteNoteViaApi(page.request, note.fileId);
});

test("a note created offline is created on the server once, without duplicated content", async ({ page, context }) => {
	const seeded = await openAppWithLoadedList(page);
	await context.setOffline(true);

	const title = `Created offline ${Date.now()}`;
	await page.locator(".nn-new-note-btn").click();
	await expect(page).toHaveURL(/#note--\d+/);
	await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true");
	await editorLocator(page).click();
	await page.keyboard.type(title);
	await page.keyboard.press("Enter");
	await page.keyboard.type("Second line written offline");
	await expect(page.locator(".nn-note-list-item.nn-active")).toContainText("Waiting to sync");
	await expect(page.locator(".nn-sync-status")).toContainText("1 change");

	await context.setOffline(false);
	// The temporary id is replaced by the real one.
	await expect(page).toHaveURL(/#note-\d+$/, { timeout: 20_000 });
	const fileId = Number(/#note-(\d+)$/.exec(page.url())?.[1]);
	expect(fileId).toBeGreaterThan(0);

	// Typing continues on the real note, and the server has everything once.
	await editorLocator(page).click();
	await page.keyboard.press("ControlOrMeta+End");
	await page.keyboard.type(" and after sync");
	await waitForCheckpointedText(page.request, fileId, "and after sync", 30_000);
	const content = await serverContent(page.request, fileId);
	expect(content.split(title).length - 1).toBe(1);
	expect(content.split("Second line written offline").length - 1).toBe(1);
	expect((await listNotes(page.request)).find((n) => n.fileId === fileId)?.title).toBe(title);

	await deleteNoteViaApi(page.request, fileId);
	await deleteNoteViaApi(page.request, seeded);
});

test("pin and move made offline are replayed on reconnect", async ({ page, context }) => {
	const note = await createNoteViaApi(page.request, { title: "Replay me" });
	const nbName = `Replay target ${Date.now()}`;
	const nbRes = await page.request.post(`${OCS}/notebooks?format=json`, { headers: { "OCS-APIRequest": "true" }, form: { name: nbName } });
	const notebook = ((await nbRes.json()) as { ocs: { data: { path: string } } }).ocs.data;
	await page.goto("/apps/nextnotes/");
	const row = page.locator(`.nn-note-list-item[data-file-id="${note.fileId}"]`);
	await expect(row).toBeVisible();

	await context.setOffline(true);
	await row.hover();
	await row.locator(".nn-note-menu-btn").click();
	await page.getByRole("menuitem", { name: "Pin to top" }).click();
	await row.hover();
	await row.locator(".nn-note-menu-btn").click();
	await page.getByRole("menuitem", { name: "Move to…" }).click();
	await page.getByRole("menuitem", { name: nbName }).click();
	await expect(page.locator(".nn-sync-status")).toContainText("2 changes");

	await context.setOffline(false);
	await expect
		.poll(async () => {
			const server = (await listNotes(page.request)).find((n) => n.fileId === note.fileId);
			return server && `${server.pinned}|${server.folder}`;
		}, { timeout: 20_000 })
		.toBe(`true|${notebook.path}`);
	await expect(page.locator(".nn-sync-status")).toBeHidden();

	await deleteNoteViaApi(page.request, note.fileId);
	await page.request.delete(`${OCS}/notebooks?path=${encodeURIComponent(`/Notes/${nbName}`)}&format=json`, { headers: { "OCS-APIRequest": "true" } });
});

test("two devices editing the same note offline both keep their changes", async ({ page, context, browser }) => {
	const note = await createNoteViaApi(page.request, { title: "Merge" });
	await openNote(page, note.fileId);
	await editorLocator(page).fill("Shared base line");
	await waitForCheckpointedText(page.request, note.fileId, "Shared base line");

	const otherContext = await browser.newContext({ storageState: bobStatePath });
	const other = await otherContext.newPage();
	await openNote(other, note.fileId);
	await expect(editorLocator(other)).toContainText("Shared base line");

	await context.setOffline(true);
	await otherContext.setOffline(true);
	for (const [p, text] of [[page, "Line from device A"], [other, "Line from device B"]] as const) {
		await editorLocator(p).click();
		await p.keyboard.press("ControlOrMeta+End");
		await p.keyboard.press("Enter");
		await p.keyboard.type(text);
	}
	await context.setOffline(false);
	await otherContext.setOffline(false);

	for (const p of [page, other]) {
		await expect(editorLocator(p)).toContainText("Line from device A", { timeout: 20_000 });
		await expect(editorLocator(p)).toContainText("Line from device B", { timeout: 20_000 });
	}
	await waitForCheckpointedText(page.request, note.fileId, "Line from device B", 30_000);
	const content = await serverContent(page.request, note.fileId);
	expect(content).toContain("Line from device A");
	expect(content.split("Shared base line").length - 1).toBe(1);

	await otherContext.close();
	await deleteNoteViaApi(page.request, note.fileId);
});

test("an image pasted offline is shown right away and uploaded when back online", async ({ page, context }) => {
	const fs = await import("node:fs");
	const path = await import("node:path");
	const note = await createNoteViaApi(page.request, { title: "Offline image" });
	await openNote(page, note.fileId);
	await editorLocator(page).fill("Offline image");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await waitForCheckpointedText(page.request, note.fileId, "Offline image");

	await context.grantPermissions(["clipboard-read", "clipboard-write"]);
	const base64 = fs.readFileSync(path.join(__dirname, "..", "fixtures-data", "test-image.png")).toString("base64");
	await context.setOffline(true);
	await page.evaluate(async (data) => {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
	}, base64);
	await page.keyboard.press("ControlOrMeta+V");

	// Displayed from this device while offline.
	const image = page.locator(".nn-annotated-image__img");
	await expect(image).toBeVisible();
	await expect(image).toHaveAttribute("src", /^blob:/);
	await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
	await expect(page.locator(".nn-sync-status")).toContainText("1 change");

	await context.setOffline(false);
	// Uploaded and the note now points at the real asset.
	await expect(image).toHaveAttribute("src", /\/assets\/asset\//, { timeout: 20_000 });
	await waitForCheckpointedText(page.request, note.fileId, "/assets/asset/", 30_000);
	expect(await serverContent(page.request, note.fileId)).not.toContain("nn-pending:");

	await deleteNoteViaApi(page.request, note.fileId);
});

test("offline edits to a note that is closed again still sync on reconnect", async ({ page, context }) => {
	const edited = await createNoteViaApi(page.request, { title: "Edited then closed" });
	const other = await createNoteViaApi(page.request, { title: "Somewhere else" });
	await openNote(page, edited.fileId);
	await editorLocator(page).fill("Closed note base");
	await waitForCheckpointedText(page.request, edited.fileId, "Closed note base");

	await context.setOffline(true);
	await editorLocator(page).click();
	await page.keyboard.press("ControlOrMeta+End");
	await page.keyboard.type(" plus an offline edit");
	// Move on to another note before the connection comes back.
	await page.locator(`.nn-note-list-item[data-file-id="${other.fileId}"]`).click();
	await expect(page).toHaveURL(new RegExp(`#note-${other.fileId}$`));

	await context.setOffline(false);
	await waitForCheckpointedText(page.request, edited.fileId, "plus an offline edit", 40_000);

	await deleteNoteViaApi(page.request, edited.fileId);
	await deleteNoteViaApi(page.request, other.fileId);
});

test("on a connection that hangs, a new note is created right away and synced once the server answers", async ({ page }) => {
	const seeded = await openAppWithLoadedList(page);
	const before = (await listNotes(page.request)).map((note) => note.fileId);

	// The server neither answers nor fails - like a very weak connection.
	const held: Array<() => Promise<void>> = [];
	await page.route(/\/ocs\/v2\.php\/apps\/nextnotes\/api\/v1\/notes\?format=json$/, (route) => {
		if (route.request().method() !== "POST") {
			return route.continue();
		}
		held.push(() => route.continue());
	});

	const title = `Weak link ${Date.now()}`;
	await page.locator(".nn-new-note-btn").click();
	// A local note (temporary negative id) after a few seconds, not minutes.
	await expect(page).toHaveURL(/#note--\d+/, { timeout: 6_000 });
	await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true");
	await editorLocator(page).click();
	await page.keyboard.type(title);
	await expect(page.locator(".nn-note-list-item.nn-active")).toContainText(title);
	await editorLocator(page).evaluate((element) => element.setAttribute("data-test-marker", "same-editor"));

	// The connection recovers: the slow request gets through after all.
	expect(held).toHaveLength(1);
	await held[0]();
	await page.unroute(/\/ocs\/v2\.php\/apps\/nextnotes\/api\/v1\/notes\?format=json$/);
	await expect(page).toHaveURL(/#note-\d+$/, { timeout: 30_000 });
	const fileId = Number(/#note-(\d+)$/.exec(page.url())?.[1]);

	// The note stayed open as it was - same editor, still focused (on a
	// phone: the keyboard stays up) - and typing just continues.
	await expect(editorLocator(page)).toHaveAttribute("data-test-marker", "same-editor");
	await expect(editorLocator(page)).toBeFocused();
	await page.keyboard.type(" continued");
	await waitForCheckpointedText(page.request, fileId, `${title} continued`, 30_000);
	await expect(page.locator(".nn-note-list-item.nn-active")).toContainText(`${title} continued`);

	// Exactly one new note on the server - the late one was removed again.
	await expect.poll(async () => (await listNotes(page.request)).filter((note) => !before.includes(note.fileId)).map((note) => note.fileId), { timeout: 15_000 }).toEqual([fileId]);
	await expect.poll(async () => (await listNotes(page.request)).find((note) => note.fileId === fileId)?.title, { timeout: 15_000 }).toBe(`${title} continued`);

	await deleteNoteViaApi(page.request, fileId);
	await deleteNoteViaApi(page.request, seeded);
});

test("requests that hang switch the app to offline mode, and it comes back by itself", async ({ page }) => {
	test.setTimeout(120_000);
	const seeded = await openAppWithLoadedList(page);

	// Every API request hangs from now on.
	const api = /\/ocs\/v2\.php\/apps\/nextnotes\/api\/v1\//;
	await page.route(api, () => undefined);
	await page.evaluate(() => (window as unknown as { nextnotes: { command(name: string): boolean } }).nextnotes.command("refresh"));
	await expect(page.locator(".nn-sync-status")).toContainText("Offline", { timeout: 25_000 });

	// Offline now, so a new note doesn't even wait the few seconds.
	await page.locator(".nn-new-note-btn").click();
	await expect(page).toHaveURL(/#note--\d+/, { timeout: 1_000 });
	await editorLocator(page).click();
	await page.keyboard.type("Typed while the server hung");

	await page.unroute(api);
	// The reconnect probe notices the server answers again and syncs.
	await expect(page).toHaveURL(/#note-\d+$/, { timeout: 45_000 });
	const fileId = Number(/#note-(\d+)$/.exec(page.url())?.[1]);
	await waitForCheckpointedText(page.request, fileId, "Typed while the server hung", 30_000);
	await expect(page.locator(".nn-sync-status")).toBeHidden();

	await deleteNoteViaApi(page.request, fileId);
	await deleteNoteViaApi(page.request, seeded);
});
