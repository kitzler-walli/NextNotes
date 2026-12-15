import path from "node:path";
import { type Page } from "@playwright/test";
import { adminStatePath } from "../global-setup";
import { test, expect, createNoteViaApi, deleteNoteViaApi, insertImageViaUi, openNote, typeInEditor } from "../fixtures";

const TEST_IMAGE_PATH = path.join(__dirname, "..", "fixtures-data", "test-image.png");

test.use({ storageState: adminStatePath });

const styleBar = (page: Page) => page.locator(".nn-annotation-style-bar");

/** Opens a style bar control by its title prefix (e.g. "Fill") - titles
 * carry the current value after a colon, see StyleBar.addPopoverControl(). */
async function openControl(page: Page, titlePrefix: string): Promise<void> {
	await styleBar(page).locator(`button[title^="${titlePrefix}:"]`).click();
	await expect(page.locator(".nn-annotation-style-bar__popover")).toBeVisible();
}

async function pickSwatch(page: Page, titlePrefix: string, colorLabel: string): Promise<void> {
	await openControl(page, titlePrefix);
	await page.locator(`.nn-annotation-style-bar__popover .nn-annotation-style-bar__swatch[title="${colorLabel}"]`).click();
}

/** `optionLabel` must match the option's whole label (a string), or be a
 * RegExp tested against it. */
async function pickOption(page: Page, titlePrefix: string, optionLabel: string | RegExp): Promise<void> {
	await openControl(page, titlePrefix);
	const pattern = typeof optionLabel === "string" ? new RegExp(`^${optionLabel}$`) : optionLabel;
	await page
		.locator(".nn-annotation-style-bar__popover .nn-annotation-style-bar__option")
		.filter({ has: page.locator("span:not(.nn-annotation-style-bar__option-icon)", { hasText: pattern }) })
		.click();
}

async function selectTool(page: Page, title: string): Promise<void> {
	await page.locator(`.nn-annotated-image__toolbar-row .nn-annotated-image__mode-btn[title="${title}"]`).click();
}

/** Drags across the image between two points given as 0-1 fractions of
 * its rendered box. */
async function dragOnImage(page: Page, from: [number, number], to: [number, number]): Promise<void> {
	const box = await page.locator(".nn-annotated-image__wrapper").boundingBox();
	if (!box) {
		throw new Error("image not visible");
	}
	await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * ((from[0] + to[0]) / 2), box.y + box.height * ((from[1] + to[1]) / 2), { steps: 4 });
	await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps: 4 });
	await page.mouse.up();
}

const layer = (page: Page) => page.locator(".nn-annotation-layer");

test("annotation shapes can be styled: colors, fills, new shapes, arrowheads, and text boxes", async ({ page }) => {
	const note = await createNoteViaApi(page.request);
	await openNote(page, note.fileId);
	await typeInEditor(page, `Annotation styles ${Date.now()}`);
	await insertImageViaUi(page, TEST_IMAGE_PATH);

	// Nothing to style in select mode with no selection.
	await expect(styleBar(page)).toBeHidden();

	// Rectangle: blue stroke, yellow fill at 50%.
	await selectTool(page, "Rectangle");
	await expect(styleBar(page)).toBeVisible();
	await pickSwatch(page, "Stroke color", "Blue");
	await pickSwatch(page, "Fill", "Yellow");
	await openControl(page, "Fill");
	await page.locator(".nn-annotation-style-bar__opacity-option", { hasText: "50%" }).click();
	await dragOnImage(page, [0.1, 0.1], [0.4, 0.35]);
	const rect = layer(page).locator("rect.nn-annotation-shape__body");
	await expect(rect).toHaveAttribute("stroke", "#1e88e5");
	await expect(rect).toHaveAttribute("fill", "#fdd835");
	await expect(rect).toHaveAttribute("fill-opacity", "0.5");

	// Ellipse and diamond pick up the same current style.
	await selectTool(page, "Ellipse");
	await pickOption(page, "Line style", "Dashed");
	await dragOnImage(page, [0.5, 0.1], [0.8, 0.35]);
	const ellipse = layer(page).locator("ellipse.nn-annotation-shape__body");
	await expect(ellipse).toHaveAttribute("stroke", "#1e88e5");
	await expect(ellipse).toHaveAttribute("stroke-dasharray", /\d/);
	await selectTool(page, "Diamond");
	await dragOnImage(page, [0.82, 0.1], [0.95, 0.3]);
	await expect(layer(page).locator("polygon.nn-annotation-shape__body")).toHaveCount(1);

	// Arrow with a circle tail and an open head, in green.
	await selectTool(page, "Arrow");
	await pickOption(page, "Line style", "Solid");
	await pickSwatch(page, "Color", "Green");
	await pickOption(page, "Start of arrow", "Circle");
	await pickOption(page, "End of arrow", "Open");
	await dragOnImage(page, [0.1, 0.6], [0.45, 0.9]);
	const arrow = layer(page).locator("g.nn-annotation-shape", { has: page.locator("polyline") });
	await expect(arrow.locator("circle")).toHaveAttribute("fill", "#43a047");
	await expect(arrow.locator("polyline")).toHaveAttribute("stroke", "#43a047");

	// Text box: serif, "Huge", white background, black medium border, typed
	// with the styles applied live in the editor.
	await selectTool(page, "Text");
	await pickSwatch(page, "Text color", "Purple");
	await pickOption(page, "Font", "Serif");
	await pickOption(page, "Font size", /^Huge/);
	await pickSwatch(page, "Background", "White");
	await pickSwatch(page, "Border color", "Black");
	await pickOption(page, "Border width", "Medium");
	const box = await page.locator(".nn-annotated-image__wrapper").boundingBox();
	if (!box) {
		throw new Error("image not visible");
	}
	// Left enough that the resize below has room before the image's edge
	// (a text box can't be resized past it).
	await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.4);
	const editor = page.locator(".nn-text-shape-editor");
	await expect(editor).toBeFocused();
	await page.keyboard.type("Styled label");
	await expect(editor).toHaveCSS("font-family", /Georgia/);
	// Changing a style while typing restyles the open editor without
	// closing it.
	await pickOption(page, "Alignment", "Center");
	await expect(editor).toBeVisible();
	await expect(editor).toHaveCSS("text-align", "center");
	await page.keyboard.type("!");
	await expect(editor).toHaveText("Styled label!");
	// Leaving Text mode commits the label (clicking the image instead
	// would commit it AND open a fresh label editor where you clicked).
	await selectTool(page, "Text");
	await expect(editor).toHaveCount(0);

	const textDiv = layer(page).locator(".nn-annotation-shape__text");
	await expect(textDiv).toHaveText("Styled label!");
	await expect(textDiv).toHaveCSS("font-family", /Georgia/);
	await expect(textDiv).toHaveCSS("color", "rgb(142, 36, 170)");
	await expect(textDiv).toHaveCSS("background-color", "rgb(255, 255, 255)");
	await expect(textDiv).toHaveCSS("border-top-style", "solid");
	await expect(textDiv).toHaveCSS("text-align", "center");

	// Select the text box and resize it by its bottom-right handle.
	const foreignObject = layer(page).locator("foreignObject");
	const before = await foreignObject.boundingBox();
	await textDiv.click();
	const handle = layer(page).locator(".nn-annotation-handle--se");
	await expect(handle).toBeVisible();
	const handleBox = await handle.boundingBox();
	if (!before || !handleBox) {
		throw new Error("missing boxes");
	}
	await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
	await page.mouse.down();
	await page.mouse.move(handleBox.x + 60, handleBox.y + 30, { steps: 5 });
	await page.mouse.up();
	const after = await layer(page).locator("foreignObject").boundingBox();
	expect(after!.width).toBeGreaterThan(before.width + 40);
	expect(after!.height).toBeGreaterThan(before.height + 15);

	// Restyling a selected shape: select the rectangle, make it red.
	await rect.click({ position: { x: 2, y: 20 } });
	await expect(styleBar(page).locator('button[title^="Stroke color:"]')).toHaveAttribute("title", "Stroke color: Blue");
	await pickSwatch(page, "Stroke color", "Red");
	await expect(rect).toHaveAttribute("stroke", "#e53935");

	// Everything survives a reload (shapes.json round trip).
	await page.waitForTimeout(1500);
	await page.reload();
	await expect(page.locator(".nn-annotated-image__img")).toBeVisible();
	await expect(layer(page).locator("rect.nn-annotation-shape__body")).toHaveAttribute("fill", "#fdd835");
	await expect(layer(page).locator("rect.nn-annotation-shape__body")).toHaveAttribute("stroke", "#e53935");
	await expect(layer(page).locator("ellipse.nn-annotation-shape__body")).toHaveCount(1);
	await expect(layer(page).locator("g.nn-annotation-shape polyline")).toHaveCount(1);
	await expect(layer(page).locator(".nn-annotation-shape__text")).toHaveCSS("font-family", /Georgia/);

	await deleteNoteViaApi(page.request, note.fileId);
});

/** Clicks into the note's own text just below the image (the paragraph
 * above it can be covered by the image's floating toolbar). */
async function clickNoteBelowImage(page: Page): Promise<void> {
	const box = (await page.locator(".nn-annotated-image").boundingBox())!;
	await page.mouse.click(box.x + 20, box.y + box.height + 30);
}

/** Places a label with the Text tool and commits it by leaving Text mode. */
async function placeLabel(page: Page, at: [number, number], text: string): Promise<void> {
	await selectTool(page, "Text");
	const box = await page.locator(".nn-annotated-image__wrapper").boundingBox();
	await page.mouse.click(box!.x + box!.width * at[0], box!.y + box!.height * at[1]);
	await page.keyboard.type(text);
	await selectTool(page, "Text");
	await expect(page.locator(".nn-text-shape-editor")).toHaveCount(0);
}

test("editing an existing label: select-all, cancel, clicking away, and edge handles never touch the note", async ({ page }) => {
	const note = await createNoteViaApi(page.request);
	await openNote(page, note.fileId);
	const noteText = `Label editing ${Date.now()}`;
	await typeInEditor(page, noteText);
	await insertImageViaUi(page, TEST_IMAGE_PATH);
	await placeLabel(page, [0.1, 0.1], "first label");
	const label = layer(page).locator(".nn-annotation-shape__text");
	const editor = page.locator(".nn-text-shape-editor");

	// Cmd/Ctrl+A selects only the label's text, and typing replaces just that.
	await label.dblclick();
	await expect(editor).toBeFocused();
	await page.keyboard.press("ControlOrMeta+a");
	await expect(editor).toBeFocused();
	await page.keyboard.type("replaced");
	await expect(editor).toHaveText("replaced");
	await selectTool(page, "Text");
	await selectTool(page, "Text");
	await expect(label).toHaveText("replaced");
	await expect(page.locator(".nn-annotated-image")).toHaveCount(1);

	// Escape while re-editing cancels the edit and keeps the old text.
	await label.dblclick();
	await page.keyboard.type(" more");
	await page.keyboard.press("Escape");
	await expect(editor).toHaveCount(0);
	await expect(label).toHaveText("replaced");

	// Clicking outside the image mid-edit commits, and clicking back in to
	// re-edit works again - no text leaks into the note either way.
	for (const suffix of [" A", " B"]) {
		await label.dblclick();
		await page.keyboard.type(suffix);
		await clickNoteBelowImage(page);
		await expect(editor).toHaveCount(0);
		await page.locator(".nn-annotated-image__wrapper").click({ position: { x: 280, y: 190 } });
	}
	await expect(label).toHaveText("replaced A B");
	await expect(page.locator(".ProseMirror p").first()).toHaveText(noteText);

	// Deselecting the image clears the shape selection too.
	await label.click();
	await expect(layer(page).locator(".nn-annotation-handle")).toHaveCount(4);
	await clickNoteBelowImage(page);
	await expect(layer(page).locator(".nn-annotation-handle")).toHaveCount(0);

	// A smaller font shrinks the label's box with it.
	await page.locator(".nn-annotated-image__wrapper").click({ position: { x: 280, y: 190 } });
	await label.click();
	const bigBox = await layer(page).locator("foreignObject").boundingBox();
	await pickOption(page, "Font size", /^Tiny/);
	const smallBox = await layer(page).locator("foreignObject").boundingBox();
	expect(smallBox!.width).toBeLessThan(bigBox!.width * 0.6);

	// A label resized down to the image's bottom edge still has a fully
	// grabbable handle there, and dragging it resizes rather than starting
	// a native drag of the whole image.
	const wrapperBox = (await page.locator(".nn-annotated-image__wrapper").boundingBox())!;
	let handle = (await layer(page).locator(".nn-annotation-handle--se").boundingBox())!;
	await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
	await page.mouse.down();
	await page.mouse.move(wrapperBox.x + wrapperBox.width * 0.6, wrapperBox.y + wrapperBox.height + 30, { steps: 5 });
	await page.mouse.up();
	handle = (await layer(page).locator(".nn-annotation-handle--se").boundingBox())!;
	expect(handle.y + handle.height).toBeLessThanOrEqual(wrapperBox.y + wrapperBox.height + 0.5);
	const before = (await layer(page).locator("foreignObject").boundingBox())!;
	await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height - 1);
	await page.mouse.down();
	await page.mouse.move(handle.x - 40, handle.y - 30, { steps: 5 });
	await page.mouse.up();
	const after = (await layer(page).locator("foreignObject").boundingBox())!;
	expect(after.width).toBeLessThan(before.width - 20);
	await expect(page.locator(".ProseMirror-selectednode")).toHaveCount(0);
	await page.keyboard.type("x");
	await expect(page.locator(".nn-annotated-image")).toHaveCount(1);

	await deleteNoteViaApi(page.request, note.fileId);
});

test("stroke width presets stay visible on a tall portrait image", async ({ page }) => {
	const note = await createNoteViaApi(page.request);
	await openNote(page, note.fileId);
	await typeInEditor(page, `Portrait strokes ${Date.now()}`);
	await insertImageViaUi(page, path.join(__dirname, "..", "fixtures-data", "test-image-tall.png"));
	await selectTool(page, "Rectangle");
	await pickOption(page, "Stroke width", "Medium");
	await dragOnImage(page, [0.1, 0.1], [0.9, 0.4]);
	// "Medium" is 0.6% of the image's longer side: at 150x600, ~3.6px -
	// not 0.6% of the 150px width (under 1px).
	const strokePx = await layer(page)
		.locator("rect.nn-annotation-shape__body")
		.evaluate((el) => {
			const svg = (el as SVGGraphicsElement).ownerSVGElement!;
			return Number(el.getAttribute("stroke-width")) * (svg.getBoundingClientRect().height / svg.viewBox.baseVal.height);
		});
	expect(strokePx).toBeGreaterThan(3);
	// Its edge is easy to hit, so it's selectable.
	await selectTool(page, "Rectangle");
	const rectBox = (await layer(page).locator("rect.nn-annotation-shape__body").boundingBox())!;
	await page.mouse.click(rectBox.x + 1, rectBox.y + rectBox.height / 2);
	await expect(layer(page).locator(".nn-annotation-handle")).toHaveCount(4);
	await deleteNoteViaApi(page.request, note.fileId);
});

test("shapes in the image's corner: selection, handles, and font growth", async ({ page }) => {
	const note = await createNoteViaApi(page.request);
	await openNote(page, note.fileId);
	await typeInEditor(page, `Corner shapes ${Date.now()}`);
	await insertImageViaUi(page, TEST_IMAGE_PATH);
	await placeLabel(page, [0.6, 0.7], "corner");
	const label = layer(page).locator(".nn-annotation-shape__text");
	const toolbar = page.locator(".nn-annotated-image__toolbar");

	// Clicking a shape on a NOT selected image selects the image too, so
	// clicking away afterwards clears the shape's handles again.
	await clickNoteBelowImage(page);
	await expect(toolbar).toBeHidden();
	await label.click();
	await expect(toolbar).toBeVisible();
	await expect(layer(page).locator(".nn-annotation-handle")).toHaveCount(4);
	await clickNoteBelowImage(page);
	await expect(layer(page).locator(".nn-annotation-handle")).toHaveCount(0);

	// Pushed into the bottom-right corner, the label's own corner handle
	// is grabbable - the image's resize handle (same corner) steps aside.
	await label.click();
	const wrapper = page.locator(".nn-annotated-image__wrapper");
	const wrapperBox = (await wrapper.boundingBox())!;
	const imageWidth = (await page.locator(".nn-annotated-image").boundingBox())!.width;
	let handle = (await layer(page).locator(".nn-annotation-handle--se").boundingBox())!;
	await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
	await page.mouse.down();
	await page.mouse.move(wrapperBox.x + wrapperBox.width + 40, wrapperBox.y + wrapperBox.height + 40, { steps: 5 });
	await page.mouse.up();
	await expect(page.locator(".nn-annotated-image__resize-handle")).toBeHidden();
	handle = (await layer(page).locator(".nn-annotation-handle--se").boundingBox())!;
	const before = (await layer(page).locator("foreignObject").boundingBox())!;
	await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
	await page.mouse.down();
	await page.mouse.move(handle.x - 30, handle.y - 20, { steps: 5 });
	await page.mouse.up();
	const after = (await layer(page).locator("foreignObject").boundingBox())!;
	expect(after.width).toBeLessThan(before.width - 15);
	expect((await page.locator(".nn-annotated-image").boundingBox())!.width).toBeCloseTo(imageWidth, 0);

	// Growing the font of a label in the corner moves the box inward
	// instead of squashing it: it stays inside the image, at full size.
	const small = (await layer(page).locator("foreignObject").boundingBox())!;
	await pickOption(page, "Font size", /^Giant/);
	const big = (await layer(page).locator("foreignObject").boundingBox())!;
	expect(big.width).toBeGreaterThan(small.width * 1.5);
	expect(big.x + big.width).toBeLessThanOrEqual(wrapperBox.x + wrapperBox.width + 1);
	expect(big.y + big.height).toBeLessThanOrEqual(wrapperBox.y + wrapperBox.height + 1);

	await deleteNoteViaApi(page.request, note.fileId);
});

test("keys pressed while the image or a shape is selected never edit the note", async ({ page }) => {
	const note = await createNoteViaApi(page.request);
	await openNote(page, note.fileId);
	const noteText = `Image keys ${Date.now()}`;
	await typeInEditor(page, noteText);
	await insertImageViaUi(page, TEST_IMAGE_PATH);
	await placeLabel(page, [0.1, 0.1], "keep me");
	const label = layer(page).locator(".nn-annotation-shape__text");

	for (const selectShape of [false, true]) {
		if (selectShape) {
			await label.click();
			await expect(layer(page).locator(".nn-annotation-handle")).toHaveCount(4);
		} else {
			await page.locator(".nn-annotated-image__wrapper").click({ position: { x: 280, y: 190 } });
		}
		// Cmd/Ctrl+A then a printable key used to select the whole note and
		// replace it - image, annotations and text - with that key.
		await page.keyboard.press("ControlOrMeta+a");
		await page.keyboard.type("x");
		await expect(page.locator(".nn-annotated-image")).toHaveCount(1);
		await expect(label).toHaveText("keep me");
		await expect(page.locator(".ProseMirror p").first()).toHaveText(noteText);
	}

	// Cmd/Ctrl+Z on the image undoes the last annotation change, not note text.
	await page.locator(".nn-annotated-image__wrapper").click({ position: { x: 280, y: 190 } });
	await page.keyboard.press("Delete"); // nothing selected: no-op
	await label.click();
	await page.keyboard.press("Delete");
	await expect(label).toHaveCount(0);
	await page.keyboard.press("ControlOrMeta+z");
	await expect(label).toHaveText("keep me");
	await page.keyboard.press("ControlOrMeta+Shift+z");
	await expect(label).toHaveCount(0);
	await expect(page.locator(".ProseMirror p").first()).toHaveText(noteText);

	await deleteNoteViaApi(page.request, note.fileId);
});

test("a label typed near the image's bottom edge stays inside the image", async ({ page }) => {
	const note = await createNoteViaApi(page.request);
	await openNote(page, note.fileId);
	await typeInEditor(page, `Label fit ${Date.now()}`);
	await insertImageViaUi(page, TEST_IMAGE_PATH);
	await selectTool(page, "Text");
	const wrapperBox = (await page.locator(".nn-annotated-image__wrapper").boundingBox())!;
	await page.mouse.click(wrapperBox.x + wrapperBox.width * 0.5, wrapperBox.y + wrapperBox.height * 0.85);
	await page.keyboard.type("a label long enough to wrap onto several lines here");
	await selectTool(page, "Text");
	const box = (await layer(page).locator("foreignObject").boundingBox())!;
	expect(box.y + box.height).toBeLessThanOrEqual(wrapperBox.y + wrapperBox.height + 1);
	expect(box.x + box.width).toBeLessThanOrEqual(wrapperBox.x + wrapperBox.width + 1);
	await deleteNoteViaApi(page.request, note.fileId);
});
