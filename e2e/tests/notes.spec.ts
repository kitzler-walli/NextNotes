import { bobStatePath } from "../global-setup";
import { test, expect, createNoteInNotebookViaUi, createNoteViaApi, deleteNoteViaApi, deleteOpenNoteViaUi, editorLocator } from "../fixtures";

test.use({ storageState: bobStatePath });

test("create, edit, and delete a note end to end through the UI", async ({ page }) => {
	await page.goto("/apps/nextnotes/");

	// The primary "New note" button creates a note in the notebook being
	// viewed (the default "Notes" one from "All notes") and opens it.
	await page.locator(".nn-new-note-btn").click();
	await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });

	const uniqueTitle = `E2E note ${Date.now()}`;
	await editorLocator(page).click();
	await editorLocator(page).fill(uniqueTitle);

	// The list row mirrors the title optimistically, without waiting for a
	// server round-trip (see App.onLocalEdit()).
	await expect(page.locator(".nn-note-list-item.nn-active .nn-note-list-item__title")).toHaveText(uniqueTitle);

	// Delete moves it to the trash (see NoteApiController::delete()) and
	// resets the editor pane back to its empty state.
	await deleteOpenNoteViaUi(page);
	await expect(page.locator(".nn-note-list-item", { hasText: uniqueTitle })).toHaveCount(0);
});

test("formatting toolbar applies bold and reflects active state", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");

	await editorLocator(page).click();
	await editorLocator(page).fill("bold me");
	await page.keyboard.press("ControlOrMeta+A");

	const boldButton = page.locator('.nn-toolbar-btn[data-cmd="bold"]');
	await boldButton.click();

	await expect(editorLocator(page).locator("strong")).toHaveText("bold me");
	await expect(boldButton).toHaveClass(/is-active/);
	await expect(boldButton).toHaveAttribute("aria-pressed", "true");

	// The same marks are reachable from the "Aa" menu (the only way on
	// narrow panes, where the B/I/U/S buttons fold away) and reflect state.
	await page.locator(".nn-style-menu-btn").click();
	await expect(page.getByRole("menuitemcheckbox", { name: "Bold" })).toHaveAttribute("aria-checked", "true");
	await page.getByRole("menuitemcheckbox", { name: "Italic" }).click();
	await expect(editorLocator(page).locator("em")).toHaveText("bold me");

	await deleteOpenNoteViaUi(page);
});

test("pinning a note moves it into the Pinned section and persists", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	const fileId = await createNoteInNotebookViaUi(page, "Notes");
	const title = `Pin me ${Date.now()}`;
	await editorLocator(page).fill(title);

	const row = page.locator(`.nn-note-list-item[data-file-id="${fileId}"]`);
	await row.hover();
	await row.locator(".nn-note-menu-btn").click();
	await page.getByRole("menuitem", { name: "Pin to top" }).click();

	const pinnedGroup = page.locator(".nn-list-group").filter({ has: page.locator(".nn-list-group__title", { hasText: /^Pinned$/ }) });
	await expect(pinnedGroup.locator(`.nn-note-list-item[data-file-id="${fileId}"]`)).toBeVisible();

	// Pin state is server-side index state (NoteApiController::pin()), so
	// it survives a reload.
	await page.reload();
	await expect(pinnedGroup.locator(`.nn-note-list-item[data-file-id="${fileId}"]`)).toBeVisible();

	await deleteOpenNoteViaUi(page);
});

test("search filters notes across notebooks and shows an empty state", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	const needle = `Findable ${Date.now()}`;
	await editorLocator(page).fill(needle);

	await page.locator(".nn-search__input").fill(needle.toLowerCase());
	await expect(page.locator(".nn-list-header__title")).toHaveText("Search");
	await expect(page.locator(".nn-note-list-item")).toHaveCount(1);
	await expect(page.locator(".nn-note-list-item__title")).toHaveText(needle);

	await page.locator(".nn-search__input").fill(`${needle} but not this`);
	await expect(page.locator(".nn-empty-list-hint")).toContainText("No results");

	await page.locator(".nn-search__input").press("Escape");
	await expect(page.locator(".nn-list-header__title")).not.toHaveText("Search");

	await deleteOpenNoteViaUi(page);
});

test("browser Back/Forward move between opened notes and back to the list", async ({ page }) => {
	const a = await createNoteViaApi(page.request, { title: "History A" });
	const b = await createNoteViaApi(page.request, { title: "History B" });
	await page.goto("/apps/nextnotes/");
	await page.locator(`.nn-note-list-item[data-file-id="${a.fileId}"]`).click();
	await expect(page).toHaveURL(new RegExp(`#note-${a.fileId}$`));
	await page.locator(`.nn-note-list-item[data-file-id="${b.fileId}"]`).click();
	await expect(page).toHaveURL(new RegExp(`#note-${b.fileId}$`));

	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`#note-${a.fileId}$`));
	await expect(page.locator(`.nn-note-list-item[data-file-id="${a.fileId}"]`)).toHaveClass(/nn-active/);

	await page.goBack();
	await expect(page.locator(".nn-editor-empty")).toBeVisible();

	await page.goForward();
	await expect(page.locator(`.nn-note-list-item[data-file-id="${a.fileId}"]`)).toHaveClass(/nn-active/);

	await deleteNoteViaApi(page.request, a.fileId);
	await deleteNoteViaApi(page.request, b.fileId);
});

test("a link to a note that doesn't exist shows an error state instead of spinning", async ({ page }) => {
	await page.goto("/apps/nextnotes/#note-999999999");
	// The editor pane's message - the note list has its own empty state
	// ("No notes yet") with the same class when the user has no notes.
	await expect(page.locator(".nn-editor-pane .nn-empty-content__title")).toHaveText("This note couldn't be opened");
});

test("a new note left empty is discarded when moving on", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await page.locator(".nn-new-note-btn").click();
	await expect(page).toHaveURL(/#note-\d+/);
	const fileId = Number(/#note-(\d+)/.exec(page.url())?.[1]);
	await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });

	await page.locator(".nn-nav-item", { hasText: "Shared with me" }).locator(".nn-nav-item__link").click();
	await page.locator(".nn-nav-item", { hasText: "All notes" }).locator(".nn-nav-item__link").click();
	await expect(page.locator(`.nn-note-list-item[data-file-id="${fileId}"]`)).toHaveCount(0);
});
