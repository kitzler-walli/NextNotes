import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { bobStatePath } from "../global-setup";
import { createNoteInNotebookViaUi, deleteOpenNoteViaUi, editorLocator } from "../fixtures";

test.use({ storageState: bobStatePath });

const PDF_PATH = path.join(__dirname, "..", "fixtures-data", "test-document.pdf");

/** Drops a PDF and a text file onto the open note, as from the desktop. */
async function dropAttachments(page: Page): Promise<void> {
	const pdf = fs.readFileSync(PDF_PATH).toString("base64");
	const dataTransfer = await page.evaluateHandle((data) => {
		const transfer = new DataTransfer();
		transfer.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], "Report.pdf", { type: "application/pdf" }));
		transfer.items.add(new File(["hello"], "notes.txt", { type: "text/plain" }));
		return transfer;
	}, pdf);
	const box = (await editorLocator(page).boundingBox())!;
	await editorLocator(page).dispatchEvent("drop", { dataTransfer, clientX: box.x + 20, clientY: box.y + 20 });
	// (Either order - each upload finishes on its own.)
	await expect(page.locator(".nn-file-attachment__name", { hasText: "Report.pdf" })).toBeVisible();
	await expect(page.locator(".nn-file-attachment__name", { hasText: "notes.txt" })).toBeVisible();
}

test("clicking a PDF attachment opens it in Nextcloud's PDF viewer", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Preview note");
	await dropAttachments(page);

	await page.locator(".nn-file-attachment__link", { hasText: "Report.pdf" }).click();
	const pdfFrame = page.locator('iframe[src*="files_pdfviewer"]');
	await expect(pdfFrame).toBeVisible();
	// pdf.js rendered the document's own text - it loaded the attachment.
	await expect(page.frameLocator('iframe[src*="files_pdfviewer"]').locator(".textLayer")).toContainText("NextNotes PDF preview", {
		timeout: 20_000,
	});

	// (Escape goes to the PDF frame, which has the keyboard focus.)
	await page.getByRole("button", { name: "Close", exact: true }).click();
	await expect(pdfFrame).toBeHidden();
	await deleteOpenNoteViaUi(page);
});

test("attachments the viewer can't show still download, and every attachment has a download button", async ({ page }) => {
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Download note");
	await dropAttachments(page);

	const [textDownload] = await Promise.all([
		page.waitForEvent("download"),
		page.locator(".nn-file-attachment__link", { hasText: "notes.txt" }).click(),
	]);
	expect(textDownload.suggestedFilename()).toBe("notes.txt");

	const pdfChip = page.locator(".nn-file-attachment", { hasText: "Report.pdf" });
	const [pdfDownload] = await Promise.all([page.waitForEvent("download"), pdfChip.locator(".nn-file-attachment__download").click()]);
	expect(pdfDownload.suggestedFilename()).toBe("Report.pdf");
	expect(fs.readFileSync(await pdfDownload.path())).toEqual(fs.readFileSync(PDF_PATH));
	await expect(page.locator('iframe[src*="files_pdfviewer"]')).toHaveCount(0);

	await deleteOpenNoteViaUi(page);
});

test("a PDF opens in the PDF viewer even when an office app also claims PDFs", async ({ page }) => {
	// Office connectors (OnlyOffice, Euro-Office) register a Viewer handler for
	// application/pdf at page start, which the Viewer prefers - and which
	// fails on an attachment ("FileId is empty"). This one stands in for it.
	await page.addInitScript(() => {
		const w = window as unknown as { _oca_viewer_handlers?: Map<string, unknown> };
		w._oca_viewer_handlers ??= new Map();
		w._oca_viewer_handlers.set("fake-office", {
			id: "fake-office",
			mimes: ["application/pdf"],
			component: {
				name: "FakeOffice",
				render: (h: (tag: string, data: object, text: string) => unknown) => h("div", { class: "fake-office" }, "FileId is empty"),
			},
		});
	});
	await page.goto("/apps/nextnotes/");
	await createNoteInNotebookViaUi(page, "Notes");
	await editorLocator(page).fill("Office note");
	await dropAttachments(page);

	await page.locator(".nn-file-attachment__link", { hasText: "Report.pdf" }).click();
	await expect(page.frameLocator('iframe[src*="files_pdfviewer"]').locator(".textLayer")).toContainText("NextNotes PDF preview", {
		timeout: 20_000,
	});
	await expect(page.locator(".fake-office")).toHaveCount(0);

	await page.getByRole("button", { name: "Close", exact: true }).click();
	await deleteOpenNoteViaUi(page);
});

