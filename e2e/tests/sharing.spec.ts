import { test, expect } from "@playwright/test";
import { adminStatePath, bobStatePath } from "../global-setup";
import { createNoteViaApi, deleteNoteViaApi, setNoteTitleAndWaitForRename, shareNoteViaApi, showCollection } from "../fixtures";

test.use({ storageState: adminStatePath });

test("admin shares a note read-only with bob, and bob sees it as such", async ({ page, browser }) => {
	const title = `Share test ${Date.now()}`;
	const note = await createNoteViaApi(page.request);
	await setNoteTitleAndWaitForRename(page, note.fileId, title);

	// permissions=1 is PERMISSION_READ alone - see OCP\Constants and
	// NoteApiController::sharedWithMe()'s read-vs-write derivation.
	await shareNoteViaApi(page.request, { path: `/Notes/${title}.nnote`, shareType: 0, shareWith: "bob", permissions: 1 });

	const bobContext = await browser.newContext({ storageState: bobStatePath });
	const bobPage = await bobContext.newPage();
	await bobPage.goto("/apps/nextnotes/");
	await showCollection(bobPage, "Shared with me");

	const sharedItem = bobPage.locator(".nn-note-list-item", { hasText: title });
	await expect(sharedItem).toBeVisible();
	await expect(sharedItem).toHaveClass(/nn-readonly/);

	await sharedItem.click();
	await expect(bobPage.locator(".nn-readonly-banner")).toBeVisible();
	await expect(bobPage.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
	// The formatting controls are only for notes bob can actually write
	// to - see EditorPane.applyPermission().
	await expect(bobPage.locator(".nn-toolbar__format")).toBeHidden();

	await bobContext.close();
	await deleteNoteViaApi(page.request, note.fileId);
});

test("a write share lets the recipient actually edit", async ({ page, browser }) => {
	const title = `Write share test ${Date.now()}`;
	const note = await createNoteViaApi(page.request);
	await setNoteTitleAndWaitForRename(page, note.fileId, title);

	// permissions=3 is PERMISSION_READ|PERMISSION_UPDATE.
	await shareNoteViaApi(page.request, { path: `/Notes/${title}.nnote`, shareType: 0, shareWith: "bob", permissions: 3 });

	const bobContext = await browser.newContext({ storageState: bobStatePath });
	const bobPage = await bobContext.newPage();
	await bobPage.goto("/apps/nextnotes/");
	await showCollection(bobPage, "Shared with me");

	const sharedItem = bobPage.locator(".nn-note-list-item", { hasText: title });
	await expect(sharedItem).not.toHaveClass(/nn-readonly/);
	await sharedItem.click();

	await expect(bobPage.locator(".ProseMirror")).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
	await expect(bobPage.locator(".nn-toolbar__format")).toBeVisible();

	await bobContext.close();
	await deleteNoteViaApi(page.request, note.fileId);
});
