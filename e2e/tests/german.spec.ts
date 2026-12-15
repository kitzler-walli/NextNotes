import { execFileSync } from "node:child_process";
import path from "node:path";
import type { Browser, BrowserContext } from "@playwright/test";
import { adminStatePath, bobStatePath } from "../global-setup";
import { test, expect, createNoteViaApi, deleteNoteViaApi, editorLocator, openNote, setNoteTitleAndWaitForRename, shareNoteViaApi } from "../fixtures";

/**
 * The interface in German. Every other spec runs in English (and selects
 * by English text in places); these check that German reaches the main
 * surfaces. Nextcloud renders a page in the signed-in user's language
 * setting (a visitor without an account gets the browser's), and the web
 * UI follows the page's <html lang> (web/src/i18n.ts).
 */
const REPO_ROOT = path.resolve(__dirname, "..", "..");

function occ(...args: string[]): string {
	return execFileSync("docker", ["compose", "-f", "docker-compose.yml", "exec", "-T", "-u", "www-data", "nextcloud", "php", "occ", ...args], { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** Runs `body` with the fixture user's Nextcloud language set to German,
 * and puts the user's own setting back afterwards, whatever happened. */
async function inGerman(user: string, body: () => Promise<void>): Promise<void> {
	let previous: string | null;
	try {
		previous = occ("user:setting", user, "core", "lang");
	} catch {
		previous = null; // not set: occ exits non-zero
	}
	occ("user:setting", user, "core", "lang", "de");
	try {
		await body();
	} finally {
		if (previous) {
			occ("user:setting", user, "core", "lang", previous);
		} else {
			occ("user:setting", "--delete", user, "core", "lang");
		}
	}
}

// The tests' own `page` is the note owner's ordinary session.
test.use({ storageState: adminStatePath });

function germanContext(browser: Browser, storageState?: string): Promise<BrowserContext> {
	return browser.newContext({ locale: "de-DE", storageState, baseURL: "http://localhost:8180" });
}

test("the notes app speaks German to a German browser", async ({ browser }) => {
	await inGerman("bob", async () => {
		const context = await germanContext(browser, bobStatePath);
		const page = await context.newPage();
		const note = await createNoteViaApi(page.request);

		await page.goto("/apps/nextnotes/");
		await expect(page.locator("html")).toHaveAttribute("lang", /^de/);

		// List header, search, navigation
		await expect(page.locator(".nn-list-header__title")).toHaveText("Alle Notizen");
		await expect(page.locator(".nn-list-header__count")).toHaveText(/^\d+ Notiz(en)?$/);
		await expect(page.locator(".nn-search__input")).toHaveAttribute("placeholder", "Alle Notizen durchsuchen");
		await expect(page.locator(".nn-new-note-btn")).toHaveText("Neue Notiz");
		await expect(page.locator(".nn-navigation")).toContainText("Mit mir geteilt");
		await expect(page.locator(".nn-navigation")).toContainText("Notizbücher");
		// A note without text carries the server's "Untitled note" - shown translated.
		await expect(page.locator(`.nn-note-list-item[data-file-id="${note.fileId}"] .nn-note-list-item__title`)).toHaveText("Unbenannte Notiz");
		await expect(page.locator(".nn-list-group__title").first()).toHaveText("Heute");

		// A menu
		await page.locator(".nn-settings-btn").click();
		await expect(page.getByRole("menuitemcheckbox", { name: "Nach Titel sortieren" }).or(page.getByRole("menuitem", { name: "Nach Titel sortieren" }))).toBeVisible();
		await page.keyboard.press("Escape");

		// The editor's toolbar tooltips
		await openNote(page, note.fileId);
		await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
		await expect(page.locator(".nn-insert-image")).toHaveAttribute("title", "Bild einfügen");
		await expect(page.locator(".nn-insert-attachment")).toHaveAttribute("title", "Datei anhängen");
		await expect(page.locator('.nn-toolbar-btn[data-cmd="bold"]')).toHaveAttribute("title", "Fett (Strg+B)");

		// A confirm dialog
		await page.locator(".nn-note-actions-btn").click();
		await page.getByRole("menuitem", { name: "Notiz löschen" }).click();
		const dialog = page.getByRole("alertdialog");
		await expect(dialog).toContainText("löschen?");
		await expect(dialog).toContainText("Papierkorb");
		await expect(dialog.getByRole("button", { name: "Notiz löschen" })).toBeVisible();
		await dialog.getByRole("button", { name: "Abbrechen" }).click();
		await expect(dialog).toHaveCount(0);

		await deleteNoteViaApi(page.request, note.fileId);
		await context.close();
	});
});

test("the administration settings speak German, including the server's own message", async ({ browser }) => {
	await inGerman("admin", async () => {
		const context = await germanContext(browser, adminStatePath);
		const page = await context.newPage();
		await page.goto("/settings/admin/nextnotes");

		const admin = page.locator("#nextnotes-admin");
		const step = (index: number) => admin.locator(".nn-admin__step").nth(index);
		await expect(step(0).locator("h3")).toContainText("1. Gemeinsames Geheimnis");
		await expect(step(0).locator(".nn-admin__status")).toHaveText("Gesetzt");
		await expect(step(1).locator("h3")).toContainText("2. Adresse des Sync-Servers");
		await expect(step(2).locator(".nn-admin__status")).toHaveText("Sync-Server erreichbar", { timeout: 15_000 });
		await expect(step(3).locator(".nn-admin__status")).toHaveText("Registriert");

		// Refused by the server (nothing is saved); its message comes from l10n/de.json.
		await admin.locator(".nn-admin__url").fill("https://cloud.example.com/notes-sync");
		await admin.getByRole("button", { name: "Speichern" }).click();
		await expect(step(1).locator(".nn-admin__status")).toContainText("Tragen Sie einen Pfad auf diesem Server ein");
		await context.close();
	});
});

test("a public link shows its banner in German to a German visitor", async ({ page, browser }) => {
	// Created and shared by the (English) owner.
	const title = `Deutsch geteilt ${Date.now()}`;
	const note = await createNoteViaApi(page.request);
	await setNoteTitleAndWaitForRename(page, note.fileId, title);
	const share = await shareNoteViaApi(page.request, { path: `/Notes/${title}.nnote`, shareType: 3, permissions: 1 });

	const context = await germanContext(browser);
	const visitor = await context.newPage();
	await visitor.goto(`/s/${share.token}`);
	await expect(visitor.locator(".ProseMirror")).toContainText(title);
	await expect(visitor.locator(".nn-public-view__banner")).toContainText("Nur ansehen");
	await expect(visitor.locator("body")).toContainText("Geteilt von");

	await context.close();
	await deleteNoteViaApi(page.request, note.fileId);
});
