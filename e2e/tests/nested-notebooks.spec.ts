import { type Page } from "@playwright/test";
import { bobStatePath } from "../global-setup";
import { test, expect, createNoteViaApi, createNotebookViaApi, deleteNotebookViaApi, listNotebooksViaApi, notebookNavItem, noteFolderViaApi, openNote } from "../fixtures";

test.use({ storageState: bobStatePath });

async function openNotebookMenu(page: Page, name: string): Promise<void> {
	const item = notebookNavItem(page, name);
	await item.hover();
	await item.locator(".nn-notebook-menu-btn").click();
}

/** The sidebar's indentation level of a notebook row (see navItem). */
async function treeDepth(page: Page, name: string): Promise<string> {
	return notebookNavItem(page, name).evaluate((li) => (li as HTMLElement).style.getPropertyValue("--nn-tree-depth"));
}

test("a notebook can be created inside another one, and collapsing the parent hides it (remembered on reload)", async ({ page }) => {
	const parentName = `Parent ${Date.now()}`;
	const childName = `Child ${Date.now()}`;
	const parent = await createNotebookViaApi(page.request, parentName);
	await page.goto("/apps/nextnotes/");

	await openNotebookMenu(page, parentName);
	await page.getByRole("menuitem", { name: "New notebook inside" }).click();
	await expect(page.locator(".nn-new-notebook-parent")).toContainText(`Inside ${parentName}`);
	await page.locator(".nn-new-notebook-input").fill(childName);
	await page.locator(".nn-new-notebook-form button[type=submit]").click();

	// Created under the parent, shown one level deeper, and opened.
	await expect(notebookNavItem(page, childName)).toBeVisible();
	await expect(page.locator(".nn-list-header__title")).toHaveText(childName);
	expect(await treeDepth(page, parentName)).toBe("0");
	expect(await treeDepth(page, childName)).toBe("1");
	const notebooks = await listNotebooksViaApi(page.request);
	expect(notebooks.find((notebook) => notebook.name === childName)).toMatchObject({ path: `${parent.path}/${childName}`, parent: parent.path });

	// A note created while the child is open lands in the child's folder.
	await page.locator(".nn-new-note-btn").click();
	await expect(page).toHaveURL(/#note-\d+/);
	const fileId = Number(/#note-(\d+)/.exec(page.url())?.[1]);
	await expect.poll(() => noteFolderViaApi(page.request, fileId)).toBe(`${parent.path}/${childName}`);

	// Collapse: the child disappears, the parent's counter includes its note.
	await notebookNavItem(page, parentName).locator(".nn-notebook-toggle").click();
	await expect(notebookNavItem(page, childName)).toHaveCount(0);
	await expect(notebookNavItem(page, parentName).locator(".nn-counter")).toHaveText("1");
	await page.reload();
	await expect(notebookNavItem(page, parentName)).toBeVisible();
	await expect(notebookNavItem(page, childName)).toHaveCount(0);

	// Expanding shows it again.
	await notebookNavItem(page, parentName).locator(".nn-notebook-toggle").click();
	await expect(notebookNavItem(page, childName)).toBeVisible();

	await deleteNotebookViaApi(page.request, parent.path);
});

test("Move to… nests a notebook inside another, taking its notes along", async ({ page }) => {
	const stamp = Date.now();
	const target = await createNotebookViaApi(page.request, `Target ${stamp}`);
	const moving = await createNotebookViaApi(page.request, `Moving ${stamp}`);
	const note = await createNoteViaApi(page.request, { path: moving.path });
	await page.goto("/apps/nextnotes/");

	await openNotebookMenu(page, moving.name);
	await page.getByRole("menuitem", { name: "Move to…" }).click();
	// It can't be moved into itself.
	await expect(page.locator(".nn-menu").getByRole("menuitem", { name: moving.name })).toHaveCount(0);
	await page.getByRole("menuitem", { name: target.name }).click();

	await expect.poll(async () => (await treeDepth(page, moving.name))).toBe("1");
	const movedPath = `${target.path}/${moving.name}`;
	await expect.poll(() => noteFolderViaApi(page.request, note.fileId)).toBe(movedPath);

	// And back to the top level.
	await openNotebookMenu(page, moving.name);
	await page.getByRole("menuitem", { name: "Move to…" }).click();
	await page.getByRole("menuitem", { name: "Notes (top level)" }).click();
	await expect.poll(() => noteFolderViaApi(page.request, note.fileId)).toBe(moving.path);
	await expect.poll(async () => (await treeDepth(page, moving.name))).toBe("0");

	await deleteNotebookViaApi(page.request, target.path);
	await deleteNotebookViaApi(page.request, moving.path);
});

test("dragging a notebook onto another one nests it there", async ({ page }) => {
	const stamp = Date.now();
	const target = await createNotebookViaApi(page.request, `Drop parent ${stamp}`);
	const dragged = await createNotebookViaApi(page.request, `Dragged ${stamp}`);
	await page.goto("/apps/nextnotes/");

	await notebookNavItem(page, dragged.name).locator(".nn-nav-item__link").dragTo(notebookNavItem(page, target.name));

	await expect
		.poll(async () => (await listNotebooksViaApi(page.request)).find((notebook) => notebook.name === dragged.name)?.parent)
		.toBe(target.path);
	await expect.poll(async () => (await treeDepth(page, dragged.name))).toBe("1");

	await deleteNotebookViaApi(page.request, target.path);
});

test("renaming a parent notebook keeps the open sub-notebook and its notes' folders in step", async ({ page }) => {
	const stamp = Date.now();
	const parent = await createNotebookViaApi(page.request, `Old parent ${stamp}`);
	const child = await createNotebookViaApi(page.request, `Inner ${stamp}`, parent.path);
	const note = await createNoteViaApi(page.request, { path: child.path });
	await page.goto("/apps/nextnotes/");
	await notebookNavItem(page, child.name).locator(".nn-nav-item__link").click();
	await expect(page.locator(".nn-list-header__title")).toHaveText(child.name);

	const newName = `New parent ${stamp}`;
	await openNotebookMenu(page, parent.name);
	await page.getByRole("menuitem", { name: "Rename" }).click();
	await page.locator(".nn-notebook-rename-input").fill(newName);
	await page.locator(".nn-notebook-rename-input").press("Enter");

	await expect(notebookNavItem(page, newName)).toBeVisible();
	// The child stays selected, and still lists its note.
	await expect(notebookNavItem(page, child.name)).toHaveClass(/nn-nav-item--active/);
	await expect(page.locator(`.nn-note-list-item[data-file-id="${note.fileId}"]`)).toBeVisible();
	await expect.poll(() => noteFolderViaApi(page.request, note.fileId)).toBe(`/Notes/${newName}/${child.name}`);

	await deleteNotebookViaApi(page.request, `/Notes/${newName}`);
});

test("deleting a notebook deletes the notebooks and notes inside it", async ({ page }) => {
	const stamp = Date.now();
	const parent = await createNotebookViaApi(page.request, `Doomed ${stamp}`);
	const child = await createNotebookViaApi(page.request, `Doomed child ${stamp}`, parent.path);
	const note = await createNoteViaApi(page.request, { path: child.path });
	await openNote(page, note.fileId);

	await openNotebookMenu(page, parent.name);
	await page.getByRole("menuitem", { name: "Delete notebook" }).click();
	await expect(page.getByRole("alertdialog")).toContainText("1 notebook and 1 note");
	await page.getByRole("alertdialog").getByRole("button", { name: "Delete notebook" }).click();

	await expect(page.locator(".nn-editor-empty")).toBeVisible();
	await expect(notebookNavItem(page, parent.name)).toHaveCount(0);
	await expect(notebookNavItem(page, child.name)).toHaveCount(0);
	const notebooks = await listNotebooksViaApi(page.request);
	expect(notebooks.some((notebook) => notebook.path.startsWith(parent.path))).toBe(false);
	await expect.poll(() => noteFolderViaApi(page.request, note.fileId)).toBeUndefined();
});

test("a sub-notebook created and moved offline is created on the server on reconnect", async ({ page, context }) => {
	const stamp = Date.now();
	const parent = await createNotebookViaApi(page.request, `Offline parent ${stamp}`);
	const other = await createNotebookViaApi(page.request, `Offline other ${stamp}`);
	await page.goto("/apps/nextnotes/");
	await expect(notebookNavItem(page, parent.name)).toBeVisible();

	await context.setOffline(true);
	const childName = `Offline child ${stamp}`;
	await openNotebookMenu(page, parent.name);
	await page.getByRole("menuitem", { name: "New notebook inside" }).click();
	await page.locator(".nn-new-notebook-input").fill(childName);
	await page.locator(".nn-new-notebook-form button[type=submit]").click();
	await expect(notebookNavItem(page, childName)).toBeVisible();
	expect(await treeDepth(page, childName)).toBe("1");

	await openNotebookMenu(page, other.name);
	await page.getByRole("menuitem", { name: "Move to…" }).click();
	await page.getByRole("menuitem", { name: childName }).click();
	await expect.poll(async () => (await treeDepth(page, other.name))).toBe("2");
	await expect(page.locator(".nn-sync-status")).toContainText("2 changes");

	await context.setOffline(false);
	await expect
		.poll(async () => (await listNotebooksViaApi(page.request)).find((notebook) => notebook.name === other.name)?.path, { timeout: 20_000 })
		.toBe(`${parent.path}/${childName}/${other.name}`);
	await expect(page.locator(".nn-sync-status")).toBeHidden();

	await deleteNotebookViaApi(page.request, parent.path);
});
