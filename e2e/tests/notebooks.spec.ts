import { test, expect } from "@playwright/test";
import { bobStatePath } from "../global-setup";
import { createNoteInNotebookViaUi, createNoteViaApi, createNotebookViaApi, deleteNotebookViaApi, deleteOpenNoteViaUi, editorLocator, notebookNavItem, openNote, waitForCheckpointedText } from "../fixtures";

test.use({ storageState: bobStatePath });

test("creating a notebook, then a note inside it, puts the note in the right folder", async ({ page }) => {
	await page.goto("/apps/nextnotes/");

	const notebookName = `E2E notebook ${Date.now()}`;
	await page.locator(".nn-new-notebook-btn").click();
	await page.locator(".nn-new-notebook-input").fill(notebookName);
	await page.locator(".nn-new-notebook-form button[type=submit]").click();

	// Creating a notebook also switches the list to it - empty so far.
	await expect(notebookNavItem(page, notebookName)).toBeVisible();
	await expect(page.locator(".nn-list-header__title")).toHaveText(notebookName);
	await expect(page.locator(".nn-empty-list-hint")).toContainText("No notes yet");

	// "New note" creates the note in the notebook being viewed. The URL
	// hash is the fileId, set as soon as the note is created.
	await page.locator(".nn-new-note-btn").click();
	await expect(page).toHaveURL(/#note-\d+/);
	await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
	const fileId = Number(/#note-(\d+)/.exec(page.url())?.[1]);

	const title = `Note in ${notebookName}`;
	await editorLocator(page).click();
	await editorLocator(page).fill(title);

	// The note's own folder is derived from wherever its .nnote file
	// actually lives on disk (see NoteFileService::relativeFolderPath()),
	// but that's only recomputed on checkpoint - which is debounced (see
	// NextcloudPersistence.ts) - so this has to wait for one rather than
	// reading the index immediately after typing.
	await waitForCheckpointedText(page.request, fileId, title);

	const listRes = await page.request.get("/ocs/v2.php/apps/nextnotes/api/v1/notes?format=json", {
		headers: { "OCS-APIRequest": "true" },
	});
	const body = (await listRes.json()) as { ocs: { data: Array<{ fileId: number; folder: string }> } };
	const created = body.ocs.data.find((note) => note.fileId === fileId);
	expect(created?.folder).toBe(`/Notes/${notebookName}`);

	await deleteOpenNoteViaUi(page);
	await deleteNotebookViaApi(page.request, notebookName);
});

test("creating a notebook with a duplicate name shows an inline error, not a silent failure", async ({ page }) => {
	await page.goto("/apps/nextnotes/");

	const notebookName = `Dup check ${Date.now()}`;
	await page.locator(".nn-new-notebook-btn").click();
	await page.locator(".nn-new-notebook-input").fill(notebookName);
	await page.locator(".nn-new-notebook-form button[type=submit]").click();
	await expect(notebookNavItem(page, notebookName)).toBeVisible();

	await page.locator(".nn-new-notebook-btn").click();
	await page.locator(".nn-new-notebook-input").fill(notebookName);
	await page.locator(".nn-new-notebook-form button[type=submit]").click();

	await expect(page.locator(".nn-new-notebook-error")).toBeVisible();
	await expect(page.locator(".nn-new-notebook-error")).toHaveText(/already exists/);
	// The form must stay open with the name intact so the user can just
	// edit it, rather than having to start over - see the .catch() handler
	// in App.submitNewNotebook().
	await expect(page.locator(".nn-new-notebook-form")).toBeVisible();
	await expect(page.locator(".nn-new-notebook-input")).toHaveValue(notebookName);

	await deleteNotebookViaApi(page.request, notebookName);
});

test("renaming a notebook via inline edit updates its notes' folder", async ({ page }) => {
	await page.goto("/apps/nextnotes/");

	const oldName = `Rename source ${Date.now()}`;
	const newName = `Rename target ${Date.now()}`;
	const notebook = await createNotebookViaApi(page.request, oldName);
	const note = await createNoteViaApi(page.request, { path: notebook.path });
	await page.reload();

	// Rename/delete live behind the notebook's "…" menu.
	const section = notebookNavItem(page, oldName);
	await section.hover();
	await section.locator(".nn-notebook-menu-btn").click();
	await page.getByRole("menuitem", { name: "Rename" }).click();
	const input = page.locator(".nn-notebook-rename-input");
	await expect(input).toHaveValue(oldName);
	await input.fill(newName);
	await input.press("Enter");

	await expect(notebookNavItem(page, newName)).toBeVisible();
	await expect(notebookNavItem(page, oldName)).toHaveCount(0);

	// NoteMapper::renameFolderPrefix() is what's actually being tested here
	// - the sidebar re-rendering under the new name could otherwise happen
	// even if the underlying note's own cached folder never got updated.
	const listRes = await page.request.get("/ocs/v2.php/apps/nextnotes/api/v1/notes?format=json", {
		headers: { "OCS-APIRequest": "true" },
	});
	const body = (await listRes.json()) as { ocs: { data: Array<{ fileId: number; folder: string }> } };
	const updated = body.ocs.data.find((n) => n.fileId === note.fileId);
	expect(updated?.folder).toBe(`/Notes/${newName}`);

	await deleteNotebookViaApi(page.request, newName);
});

test("deleting a notebook while one of its notes is open resets the editor to empty", async ({ page }) => {
	await page.goto("/apps/nextnotes/");

	const notebookName = `Delete target ${Date.now()}`;
	const notebook = await createNotebookViaApi(page.request, notebookName);
	const note = await createNoteViaApi(page.request, { path: notebook.path });

	await openNote(page, note.fileId);
	await expect(page.locator(".nn-editor-empty")).toBeHidden();

	const section = notebookNavItem(page, notebookName);
	await section.hover();
	await section.locator(".nn-notebook-menu-btn").click();
	await page.getByRole("menuitem", { name: "Delete notebook" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Delete notebook" }).click();

	await expect(page.locator(".nn-editor-empty")).toBeVisible();
	await expect(notebookNavItem(page, notebookName)).toHaveCount(0);
});

test("dragging a note onto a notebook moves it there", async ({ page }) => {
	const notebookName = `Drop target ${Date.now()}`;
	const notebook = await createNotebookViaApi(page.request, notebookName);
	await page.goto("/apps/nextnotes/");
	const fileId = await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill(`Drag me ${Date.now()}`);

	await page.locator(`.nn-note-list-item[data-file-id="${fileId}"]`).dragTo(notebookNavItem(page, notebookName));

	await expect
		.poll(async () => {
			const res = await page.request.get("/ocs/v2.php/apps/nextnotes/api/v1/notes?format=json", { headers: { "OCS-APIRequest": "true" } });
			const body = (await res.json()) as { ocs: { data: Array<{ fileId: number; folder: string }> } };
			return body.ocs.data.find((n) => n.fileId === fileId)?.folder;
		})
		.toBe(notebook.path);
	await expect(notebookNavItem(page, notebookName).locator(".nn-counter")).toHaveText("1");

	await deleteNotebookViaApi(page.request, notebookName);
});
