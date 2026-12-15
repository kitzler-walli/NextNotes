import { type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { bobStatePath } from "../global-setup";
import { test, expect, createNoteInNotebookViaUi, deleteOpenNoteViaUi, editorLocator } from "../fixtures";

test.use({ storageState: bobStatePath });

const IMAGE_PATH = path.join(__dirname, "..", "fixtures-data", "test-image.png");

async function pasteImage(page: Page): Promise<void> {
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const base64 = fs.readFileSync(IMAGE_PATH).toString("base64");
	await page.evaluate(async (data) => {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
	}, base64);
	await page.keyboard.press("ControlOrMeta+V");
	await expect(page.locator(".nn-annotated-image__img")).toBeVisible();
	await expect(page.locator(".nn-upload-placeholder")).toHaveCount(0);
}

/** Top-level blocks of the note, as "type:text" strings. */
function blocks(page: Page) {
	return editorLocator(page).evaluate((el) =>
		Array.from(el.children).map((child) => (child.classList.contains("nn-annotated-image") ? "image" : `${child.tagName.toLowerCase()}:${child.textContent?.trim()}`)),
	);
}

/** A real click at the bottom of the note pane, in the blank space below
 * the note - where you'd naturally click to continue a note. With an
 * image in the note that's below the editable text area itself, in the
 * pane's own padding. */
async function clickBelowContent(page: Page): Promise<void> {
	await page.locator(".nn-editor-body").evaluate((el) => (el.scrollTop = el.scrollHeight));
	const body = (await page.locator(".nn-editor-body").boundingBox())!;
	const x = body.x + body.width / 2;
	const y = body.y + body.height - 20;
	const target = await page.evaluate(({ x, y }) => (document.elementFromPoint(x, y) as HTMLElement).className, { x, y });
	expect(target, "click should land in the blank space, not on the text").not.toContain("ProseMirror");
	await page.mouse.click(x, y);
}

test("clicking below a pasted image puts the caret after it", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Caret after image");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await pasteImage(page);

	// Move the caret away first, so the click has to do the work.
	await editorLocator(page).locator("p").first().click();
	await clickBelowContent(page);
	await page.keyboard.type("typed after the image");

	expect(await blocks(page)).toEqual(["p:Caret after image", "image", "p:typed after the image"]);
	await deleteOpenNoteViaUi(page);
});

test("clicking below a note that ends directly with an image adds a line to type on", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Ends with image");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await pasteImage(page);
	// Remove the empty line after the image, so the image is the last block.
	await page.keyboard.press("Backspace");
	await expect.poll(() => blocks(page)).toEqual(["p:Ends with image", "image"]);

	await editorLocator(page).locator("p").first().click();
	await clickBelowContent(page);
	await page.keyboard.type("new line");

	expect(await blocks(page)).toEqual(["p:Ends with image", "image", "p:new line"]);
	await deleteOpenNoteViaUi(page);
});

test("clicking below text puts the caret at the end, and clicking in the margin picks that line", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("First line");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Last line");

	await editorLocator(page).locator("p").first().click();
	await clickBelowContent(page);
	await page.keyboard.type(" end");
	expect(await blocks(page)).toEqual(["p:First line", "p:Last line end"]);

	// Right-hand margin, level with the title line.
	const body = (await page.locator(".nn-editor-body").boundingBox())!;
	const title = (await editorLocator(page).locator("p").first().boundingBox())!;
	await page.mouse.click(body.x + body.width - 15, title.y + title.height / 2);
	await page.keyboard.type("!");
	expect(await blocks(page)).toEqual(["p:First line!", "p:Last line end"]);

	await deleteOpenNoteViaUi(page);
});
