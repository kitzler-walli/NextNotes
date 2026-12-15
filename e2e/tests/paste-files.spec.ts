import { type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { bobStatePath } from "../global-setup";
import { test, expect, createNoteInNotebookViaUi, deleteOpenNoteViaUi, editorLocator } from "../fixtures";

test.use({ storageState: bobStatePath });

const IMAGE_PATH = path.join(__dirname, "..", "fixtures-data", "test-image.png");

/** Puts a PNG on the real system clipboard via the async Clipboard API
 * (not a synthetic ClipboardEvent), so the paste below goes through the
 * browser's own paste pipeline exactly like Cmd+V after a screenshot. */
async function copyImageToClipboard(page: Page): Promise<void> {
	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	const base64 = fs.readFileSync(IMAGE_PATH).toString("base64");
	await page.evaluate(async (data) => {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		await navigator.clipboard.write([new ClipboardItem({ "image/png": new Blob([bytes], { type: "image/png" }) })]);
	}, base64);
}

test("pasting an image from the clipboard inserts it at the cursor and persists", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Pasted image note");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await page.keyboard.type("before");

	await copyImageToClipboard(page);
	await page.keyboard.press("ControlOrMeta+V");

	const image = page.locator(".nn-annotated-image__img");
	await expect(image).toBeVisible();
	await expect(page.locator(".nn-upload-placeholder")).toHaveCount(0);
	// Actually loaded from the note bundle, not a broken <img>.
	await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

	// Typing continues after the image rather than replacing it.
	await page.keyboard.type("after");
	await expect(editorLocator(page)).toContainText("after");
	await expect(image).toBeVisible();

	await page.reload();
	await expect(page.locator(".nn-annotated-image__img")).toBeVisible();
	await expect.poll(() => page.locator(".nn-annotated-image__img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

	await deleteOpenNoteViaUi(page);
});

test("pasting text keeps working normally", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Text paste note");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");

	await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
	await page.evaluate(() => navigator.clipboard.writeText("plain pasted text"));
	await page.keyboard.press("ControlOrMeta+V");

	await expect(editorLocator(page)).toContainText("plain pasted text");
	await expect(page.locator(".nn-annotated-image")).toHaveCount(0);

	await deleteOpenNoteViaUi(page);
});

test("dropping files from the desktop adds an image and an attachment", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Drop note");

	const base64 = fs.readFileSync(IMAGE_PATH).toString("base64");
	const dataTransfer = await page.evaluateHandle((data) => {
		const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
		const transfer = new DataTransfer();
		transfer.items.add(new File([bytes], "dropped.png", { type: "image/png" }));
		transfer.items.add(new File(["hello"], "notes.txt", { type: "text/plain" }));
		return transfer;
	}, base64);
	// ProseMirror resolves the drop position from the pointer coordinates
	// and ignores drops that aren't over the document.
	const box = (await editorLocator(page).boundingBox())!;
	await editorLocator(page).dispatchEvent("drop", { dataTransfer, clientX: box.x + 20, clientY: box.y + 20 });

	await expect(page.locator(".nn-annotated-image__img")).toBeVisible();
	await expect(page.locator(".nn-file-attachment__name")).toHaveText("notes.txt");

	await deleteOpenNoteViaUi(page);
});

/** A DataTransfer carrying files, as the OS would hand to a drop. */
async function fileTransfer(page: Page, files: Array<{ name: string; type: string; base64?: string; text?: string }>) {
	return page.evaluateHandle((specs) => {
		const transfer = new DataTransfer();
		for (const spec of specs) {
			const content = spec.base64 ? Uint8Array.from(atob(spec.base64), (c) => c.charCodeAt(0)) : (spec.text ?? "");
			transfer.items.add(new File([content], spec.name, { type: spec.type }));
		}
		return transfer;
	}, files);
}

/** Fires the dragenter/dragover/drop sequence a real OS drag produces at (x, y). */
async function dropAt(page: Page, x: number, y: number, dataTransfer: Awaited<ReturnType<typeof fileTransfer>>): Promise<void> {
	await page.evaluate(
		({ x, y, dataTransfer }) => {
			const target = document.elementFromPoint(x, y)!;
			for (const type of ["dragenter", "dragover", "drop"]) {
				target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: x, clientY: y }));
			}
		},
		{ x, y, dataTransfer },
	);
}

test("dropping a file in the margin beside or below the note adds it to the note", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Margin drop note");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	await page.keyboard.type("Second line");

	const pane = (await page.locator(".nn-editor-body").boundingBox())!;
	const title = (await editorLocator(page).locator("p").first().boundingBox())!;
	// Right margin, level with the title - outside the text column. Lands
	// right after the title, i.e. before "Second line".
	await dropAt(page, pane.x + pane.width - 10, title.y + title.height / 2, await fileTransfer(page, [{ name: "beside.txt", type: "text/plain", text: "a" }]));
	await expect(page.locator(".nn-file-attachment__name")).toHaveText(["beside.txt"]);
	// Far below the note's content -> appended at the end.
	await dropAt(page, pane.x + pane.width / 2, pane.y + pane.height - 20, await fileTransfer(page, [{ name: "below.txt", type: "text/plain", text: "b" }]));

	await expect(page.locator(".nn-file-attachment__name")).toHaveText(["beside.txt", "below.txt"]);
	// Document order: title, beside.txt, "Second line", below.txt.
	const order = await editorLocator(page).evaluate((el) =>
		Array.from(el.children).map((child) => child.querySelector(".nn-file-attachment__name")?.textContent ?? child.textContent?.trim()),
	);
	expect(order.filter(Boolean)).toEqual(["Margin drop note", "beside.txt", "Second line", "below.txt"]);
	await expect(page.locator(".nn-editor-pane--drop-target")).toHaveCount(0);
	await expect(page).toHaveURL(/\/apps\/nextnotes\//);

	await deleteOpenNoteViaUi(page);
});

test("dropping files onto the note list creates a new note titled after the first file", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	const base64 = fs.readFileSync(IMAGE_PATH).toString("base64");
	const list = (await page.locator(".nn-list-body").boundingBox())!;
	await dropAt(page, list.x + list.width / 2, list.y + list.height - 40, await fileTransfer(page, [{ name: "Holiday photo.png", type: "image/png", base64 }]));

	await expect(page).toHaveURL(/#note-\d+/);
	await expect(page.locator(".nn-annotated-image__img")).toBeVisible();
	await expect(page.locator(".nn-note-list-item.nn-active .nn-note-list-item__title")).toHaveText("Holiday photo");

	// A note that only holds dropped files isn't "empty" - it must survive moving on.
	const fileId = Number(/#note-(\d+)/.exec(page.url())?.[1]);
	await page.locator(".nn-nav-item", { hasText: "Shared with me" }).locator(".nn-nav-item__link").click();
	await page.locator(".nn-nav-item", { hasText: "All notes" }).locator(".nn-nav-item__link").click();
	await expect(page.locator(`.nn-note-list-item[data-file-id="${fileId}"]`)).toBeVisible();

	await page.locator(`.nn-note-list-item[data-file-id="${fileId}"]`).click();
	await deleteOpenNoteViaUi(page);
});

test("a file dropped where it isn't accepted doesn't navigate away from the app", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	const nav = (await page.locator(".nn-navigation").boundingBox())!;
	const handled = await page.evaluate(
		({ x, y }) => {
			const transfer = new DataTransfer();
			transfer.items.add(new File(["x"], "stray.txt", { type: "text/plain" }));
			const drop = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: x, clientY: y });
			document.elementFromPoint(x, y)!.dispatchEvent(drop);
			return drop.defaultPrevented;
		},
		{ x: nav.x + nav.width / 2, y: nav.y + nav.height / 2 },
	);
	// defaultPrevented is what stops the browser from opening the file in the tab.
	expect(handled).toBe(true);
});

test("a file the server refuses for its size says so, with the server's limit", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Size limit note");
	// The server's answer when PHP's upload limits refuse a file
	// (AssetController::create) - simulated, the dev server allows 512 MB.
	await page.route(/\/api\/v1\/notes\/\d+\/assets\?/, (route) =>
		route.request().method() === "POST"
			? route.fulfill({
					status: 413,
					contentType: "application/json",
					body: JSON.stringify({ ocs: { meta: { status: "failure", statuscode: 413 }, data: { message: "too large", maxBytes: 2 * 1024 * 1024 } } }),
				})
			: route.continue(),
	);

	const dataTransfer = await fileTransfer(page, [{ name: "clip.mp4", type: "video/mp4", text: "x".repeat(3 * 1024 * 1024) }]);
	const box = (await editorLocator(page).boundingBox())!;
	await editorLocator(page).dispatchEvent("drop", { dataTransfer, clientX: box.x + 20, clientY: box.y + 20 });

	await expect(page.locator(".nn-toast")).toContainText('Couldn\'t add "clip.mp4" - it\'s 3.0 MB, the server accepts up to 2.0 MB per file.');
	await expect(page.locator(".nn-file-attachment")).toHaveCount(0);
	await page.unroute(/\/api\/v1\/notes\/\d+\/assets\?/);
	await deleteOpenNoteViaUi(page);
});
