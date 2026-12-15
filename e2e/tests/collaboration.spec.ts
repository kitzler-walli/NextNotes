import { test, expect } from "@playwright/test";
import { adminStatePath, bobStatePath } from "../global-setup";
import { createNoteViaApi, deleteNoteViaApi, editorLocator, openNote, setNoteTitleAndWaitForRename, shareNoteViaApi, waitForCheckpointedText } from "../fixtures";

/**
 * The core value proposition of this app over a plain file: two people
 * editing the same note live. Both browser contexts are created manually
 * (rather than via test.use()) since a single test needs two
 * simultaneously-authenticated sessions, not one.
 */
test("live edits from one user appear in another user's editor, and persist to a checkpoint", async ({ browser }) => {
	const adminContext = await browser.newContext({ storageState: adminStatePath });
	const adminPage = await adminContext.newPage();

	const title = `Collab test ${Date.now()}`;
	const note = await createNoteViaApi(adminPage.request);
	await setNoteTitleAndWaitForRename(adminPage, note.fileId, title);
	await shareNoteViaApi(adminPage.request, { path: `/Notes/${title}.nnote`, shareType: 0, shareWith: "bob", permissions: 3 });

	const bobContext = await browser.newContext({ storageState: bobStatePath });
	const bobPage = await bobContext.newPage();
	await openNote(bobPage, note.fileId);

	const marker = `live-sync-${Date.now()}`;
	await editorLocator(adminPage).click();
	await editorLocator(adminPage).fill(marker);

	// Propagation is near-instant over the Yjs/Hocuspocus websocket, well
	// under the (much longer) debounced-checkpoint interval this asserts
	// against next. toContainText (not toHaveText): the collaboration
	// cursor extension renders the remote user's name as an inline label
	// right in the content flow (see .collaboration-cursor__label in
	// style.css), so the element's exact text also legitimately includes
	// "admin" alongside the typed marker.
	await expect(editorLocator(bobPage)).toContainText(marker, { timeout: 10_000 });

	// The Yjs sync working is not the same thing as it actually landing in
	// the .nnote file - assert the debounced checkpoint independently.
	await waitForCheckpointedText(adminPage.request, note.fileId, marker);

	// Delete before closing the contexts - once adminContext is closed its
	// request API is disposed too, which would make this a no-op cleanup.
	await deleteNoteViaApi(adminPage.request, note.fileId);
	await adminContext.close();
	await bobContext.close();
});

test("presence: a remote collaborator's cursor is visible", async ({ browser }) => {
	const adminContext = await browser.newContext({ storageState: adminStatePath });
	const adminPage = await adminContext.newPage();

	const title = `Presence test ${Date.now()}`;
	const note = await createNoteViaApi(adminPage.request);
	await setNoteTitleAndWaitForRename(adminPage, note.fileId, title);
	await shareNoteViaApi(adminPage.request, { path: `/Notes/${title}.nnote`, shareType: 0, shareWith: "bob", permissions: 3 });

	const bobContext = await browser.newContext({ storageState: bobStatePath });
	const bobPage = await bobContext.newPage();
	await openNote(bobPage, note.fileId);

	// Typing (rather than just connecting) is what actually moves the
	// cursor/selection Yjs awareness broadcasts - see
	// CollaborationCursor.configure() in createEditor.ts.
	await editorLocator(adminPage).click();
	await editorLocator(adminPage).fill("some content to anchor a cursor position");

	await expect(bobPage.locator(".collaboration-cursor__label")).toBeVisible({ timeout: 10_000 });

	await deleteNoteViaApi(adminPage.request, note.fileId);
	await adminContext.close();
	await bobContext.close();
});
