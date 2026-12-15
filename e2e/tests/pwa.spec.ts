import { type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { bobStatePath } from "../global-setup";
import { test, expect, createNoteViaApi, deleteNoteViaApi, editorLocator, openNote, waitForCheckpointedText } from "../fixtures";

test.use({ storageState: bobStatePath });

async function waitForServiceWorkerControl(page: Page): Promise<void> {
	await page.goto("/apps/nextnotes/");
	await page.evaluate(() => navigator.serviceWorker.ready);
	// A page is only controlled by a worker registered during an earlier load.
	await page.reload();
	await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
}

test("the service worker controls the app with the app-wide scope", async ({ page }) => {
	await waitForServiceWorkerControl(page);
	const { scope, script } = await page.evaluate(async () => {
		const registration = await navigator.serviceWorker.getRegistration();
		return { scope: registration?.scope, script: registration?.active?.scriptURL };
	});
	expect(scope).toMatch(/\/apps\/nextnotes\/$/);
	// Through index.php even with pretty URLs: web servers answer a bare
	// /apps/nextnotes/sw.js with 404 (served as a missing static file).
	expect(script).toMatch(/\/index\.php\/apps\/nextnotes\/sw\.js$/);
});

test("the app passes the browser's installability checks", async ({ page }) => {
	await waitForServiceWorkerControl(page);
	const cdp = await page.context().newCDPSession(page);
	const manifest = (await cdp.send("Page.getAppManifest")) as { errors: Array<{ message: string }>; url: string };
	expect(manifest.url).toContain("/apps/theming/manifest/nextnotes");
	expect(manifest.errors).toEqual([]);
	const { installabilityErrors } = (await cdp.send("Page.getInstallabilityErrors")) as { installabilityErrors: Array<{ errorId: string }> };
	// Playwright contexts are incognito-like, which Chrome never installs from.
	expect(installabilityErrors.map((e) => e.errorId).filter((id) => id !== "in-incognito")).toEqual([]);
});

test("the app starts offline, with notes and their images", async ({ page, context }) => {
	const note = await createNoteViaApi(page.request, { title: "PWA offline" });
	await openNote(page, note.fileId);
	await editorLocator(page).fill("Readable after an offline reload");
	await page.keyboard.press("End");
	await page.keyboard.press("Enter");
	const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".nn-insert-image").click()]);
	await chooser.setFiles(path.join(__dirname, "..", "fixtures-data", "test-image.png"));
	await expect(page.locator(".nn-annotated-image__img")).toHaveAttribute("src", /\/assets\/asset\//);
	await waitForCheckpointedText(page.request, note.fileId, "/assets/asset/");

	await waitForServiceWorkerControl(page);
	// Background download of all notes (and their images) for offline use.
	await page.waitForTimeout(3000);

	await context.setOffline(true);
	await page.goto(`/apps/nextnotes/#note-${note.fileId}`);
	await expect(page.locator(".nn-note-list-item").first()).toBeVisible();
	await expect(page.locator(".nn-sync-status")).toContainText("Offline");
	await expect(editorLocator(page)).toContainText("Readable after an offline reload");
	const image = page.locator(".nn-annotated-image__img");
	await expect(image).toBeVisible();
	await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

	await context.setOffline(false);
	await deleteNoteViaApi(page.request, note.fileId);
});
