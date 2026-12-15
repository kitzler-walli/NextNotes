import type { APIRequestContext, Browser, BrowserContext, Page } from "@playwright/test";
import { expect, test as base } from "@playwright/test";
import { adminStatePath, bobStatePath } from "./global-setup";

export { expect };

const OCS_BASE = "/ocs/v2.php/apps/nextnotes/api/v1";
const OCS_HEADERS = { "OCS-APIRequest": "true" };

async function listNoteIds(request: APIRequestContext): Promise<number[]> {
	const res = await request.get(`${OCS_BASE}/notes?format=json`, { headers: OCS_HEADERS });
	expect(res.ok(), `listing notes failed: ${res.status()}`).toBeTruthy();
	return ((await res.json()) as OcsEnvelope<Array<{ fileId: number }>>).ocs.data.map((note) => note.fileId);
}

/**
 * The suite's `test`: like Playwright's, plus a guarantee that a test
 * leaves the shared dev stack as it found it. Around every test it
 * compares the note lists of both fixture users (admin, bob) and deletes
 * whatever is new afterwards - also when the test failed or timed out
 * before its own cleanup line, and for notes made through the UI or
 * synced from an offline outbox, which a list of "notes this test created
 * via the API" would miss. Tests still delete their notes themselves
 * where that is part of the flow; this is the net underneath.
 */
export const test = base.extend<{ leavesNoNotesBehind: void }>({
	leavesNoNotesBehind: [
		async ({ playwright, baseURL }, use) => {
			const users = await Promise.all(
				[adminStatePath, bobStatePath].map(async (storageState) => {
					const request = await playwright.request.newContext({ baseURL, storageState });
					return { request, before: new Set(await listNoteIds(request)) };
				}),
			);
			await use();
			for (const { request, before } of users) {
				for (const fileId of await listNoteIds(request)) {
					if (!before.has(fileId)) {
						await deleteNoteViaApi(request, fileId);
					}
				}
				await request.dispose();
			}
		},
		{ auto: true },
	],
});

interface OcsEnvelope<T> {
	ocs: { data: T };
}

interface NoteSummary {
	fileId: number;
	title: string | null;
}

/**
 * A browser context with no Nextcloud session at all - for "what does a
 * visitor without an account get" checks. A bare `browser.newContext()`
 * is NOT that: inside a spec with `test.use({ storageState })`, Playwright
 * applies that state to every context the test opens, so the "anonymous"
 * visitor was the signed-in user. Besides proving nothing about anonymous
 * access, this broke later tests: entering a share password makes
 * Nextcloud issue a new session id, which replaced the user's session on
 * the server and left the saved login state (used by every following
 * test) invalid - all requests answered 401 from then on.
 */
export function anonymousContext(browser: Browser): Promise<BrowserContext> {
	return browser.newContext({ storageState: { cookies: [], origins: [] } });
}

/**
 * Creates a note via the same OCS API the web app itself uses, bypassing
 * the UI - most specs care about verifying one specific flow (sharing,
 * collaboration, permissions), not re-proving "clicking + New note
 * works" every time, which has its own dedicated test in notes.spec.ts.
 * Uses `page.request` (not the standalone `request` fixture) so it shares
 * the page's own browser-context cookies - required since NoteApiController
 * is an OCSController that authenticates via session cookie + the
 * OCS-APIRequest header, not a separate token.
 */
export async function createNoteViaApi(request: APIRequestContext, options: { path?: string; title?: string } = {}): Promise<NoteSummary> {
	const res = await request.post(`${OCS_BASE}/notes?format=json`, {
		headers: { "OCS-APIRequest": "true" },
		form: { path: options.path ?? "/Notes", title: options.title ?? "Untitled note" },
	});
	expect(res.ok(), `createNoteViaApi failed: ${res.status()} ${await res.text()}`).toBeTruthy();
	const body = (await res.json()) as OcsEnvelope<{ fileId: number; title: string | null }>;
	return { fileId: body.ocs.data.fileId, title: body.ocs.data.title };
}

/**
 * Deletes a note and makes sure it is gone. The request used to be fired
 * without looking at the answer, and it does fail: while an upload or a
 * checkpoint holds the note's file lock (an image or a drawing saved a
 * moment earlier - typical at the end of a test), the server answers 500
 * ("... is locked"), and the note stayed in the dev stack for good. So:
 * retry while the file is busy, accept "already gone", fail on anything
 * else.
 */
export async function deleteNoteViaApi(request: APIRequestContext, fileId: number): Promise<void> {
	const deadline = Date.now() + 20_000;
	let status = 0;
	for (let wait = 250; ; wait = Math.min(wait * 2, 1000)) {
		const res = await request.delete(`${OCS_BASE}/notes/${fileId}?format=json`, { headers: OCS_HEADERS });
		status = res.status();
		if (res.ok() || status === 404 || Date.now() > deadline) {
			break;
		}
		await new Promise((resolve) => setTimeout(resolve, wait));
	}
	expect(status === 404 || (status >= 200 && status < 300), `deleting note ${fileId} kept failing, last status ${status}`).toBeTruthy();
}

/** Nextcloud's own OCS Share API (files_sharing app), not a NextNotes
 * endpoint - shares are created against a WebDAV-style path, not a
 * fileId. That path is NOT predictable right after createNoteViaApi():
 * the `title` param there only sets the cosmetic meta.json title, not the
 * physical filename - the file only gets renamed to match real content
 * once that content is actually checkpointed (see
 * NoteFileService::renameToMatchTitle(), called from
 * InternalBundleController::update(), not from create()). Use
 * setNoteTitleAndWaitForRename() first to get a predictable path. */
export async function shareNoteViaApi(
	request: APIRequestContext,
	options: { path: string; shareType: 0 | 3; shareWith?: string; permissions: number; password?: string },
): Promise<{ token?: string }> {
	const form: Record<string, string> = {
		path: options.path,
		shareType: String(options.shareType),
		permissions: String(options.permissions),
	};
	if (options.shareWith) {
		form.shareWith = options.shareWith;
	}
	if (options.password) {
		form.password = options.password;
	}
	const res = await request.post("/ocs/v2.php/apps/files_sharing/api/v1/shares?format=json", {
		headers: { "OCS-APIRequest": "true" },
		form,
	});
	expect(res.ok(), `shareNoteViaApi failed: ${res.status()} ${await res.text()}`).toBeTruthy();
	const body = (await res.json()) as OcsEnvelope<{ token?: string }>;
	return body.ocs.data;
}

export async function createNotebookViaApi(request: APIRequestContext, name: string, parent = "/Notes"): Promise<{ name: string; path: string; parent: string }> {
	const res = await request.post(`${OCS_BASE}/notebooks?format=json`, {
		headers: { "OCS-APIRequest": "true" },
		form: { name, parent },
	});
	expect(res.ok(), `createNotebookViaApi failed: ${res.status()} ${await res.text()}`).toBeTruthy();
	const body = (await res.json()) as OcsEnvelope<{ name: string; path: string; parent: string }>;
	return body.ocs.data;
}

/** Moves the notebook (and everything in it) to the trash, like deleting
 * any other folder - used for test cleanup. Takes a top-level notebook's
 * name, or a full path ("/Notes/…") for any notebook. */
export async function deleteNotebookViaApi(request: APIRequestContext, nameOrPath: string): Promise<void> {
	const path = nameOrPath.startsWith("/") ? nameOrPath : `/Notes/${nameOrPath}`;
	await request.delete(`${OCS_BASE}/notebooks?path=${encodeURIComponent(path)}&format=json`, {
		headers: { "OCS-APIRequest": "true" },
	});
}

export async function listNotebooksViaApi(request: APIRequestContext): Promise<Array<{ name: string; path: string; parent: string | null }>> {
	const res = await request.get(`${OCS_BASE}/notebooks?format=json`, { headers: { "OCS-APIRequest": "true" } });
	return ((await res.json()) as OcsEnvelope<Array<{ name: string; path: string; parent: string | null }>>).ocs.data;
}

export async function noteFolderViaApi(request: APIRequestContext, fileId: number): Promise<string | undefined> {
	const res = await request.get(`${OCS_BASE}/notes?format=json`, { headers: { "OCS-APIRequest": "true" } });
	return ((await res.json()) as OcsEnvelope<Array<{ fileId: number; folder: string }>>).ocs.data.find((note) => note.fileId === fileId)?.folder;
}

/** Navigates straight to a note via its deep-link hash and waits for the
 * collaborative editor to finish its initial sync (contenteditable only
 * flips once Hocuspocus reports synced - see createEditor.ts), rather
 * than an arbitrary timeout. */
export async function openNote(page: Page, fileId: number): Promise<void> {
	await page.goto(`/apps/nextnotes/#note-${fileId}`);
	await expect(page.locator(".ProseMirror")).toBeVisible();
	await expect
		.poll(async () => page.locator(".ProseMirror").getAttribute("contenteditable"), {
			timeout: 15_000,
		})
		.not.toBeNull();
}

export function editorLocator(page: Page) {
	return page.locator(".ProseMirror");
}

/** A notebook's entry in the navigation column, matched by its exact
 * name (a plain `hasText` would also match "Notes" inside "My notes"). */
export function notebookNavItem(page: Page, exactName: string) {
	return page.locator(".nn-notebook").filter({
		has: page.locator(".nn-nav-item__label", { hasText: new RegExp(`^${exactName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }),
	});
}

/** Shows a collection ("All notes", "Shared with me", or a notebook name)
 * in the note list column. */
export async function showCollection(page: Page, name: string): Promise<void> {
	await page.locator(".nn-nav-item").filter({ has: page.locator(".nn-nav-item__label", { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`) }) }).locator(".nn-nav-item__link").click();
	await expect(page.locator(".nn-list-header__title")).toHaveText(name);
}

/** Creates a note in `notebookName` through the UI - the notebook's own
 * "…" menu -> "New note here" - and waits until it's open and editable. */
export async function createNoteInNotebookViaUi(page: Page, notebookName: string): Promise<number> {
	const item = notebookNavItem(page, notebookName);
	await item.hover();
	await item.locator(".nn-notebook-menu-btn").click();
	await page.getByRole("menuitem", { name: "New note here" }).click();
	await expect(page).toHaveURL(/#note-\d+/);
	await expect(editorLocator(page)).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
	return Number(/#note-(\d+)/.exec(page.url())?.[1]);
}

/** Deletes the open note via the editor header's "…" menu and confirms
 * the in-app dialog. */
export async function deleteOpenNoteViaUi(page: Page): Promise<void> {
	await page.locator(".nn-note-actions-btn").click();
	await page.getByRole("menuitem", { name: "Delete note" }).click();
	await page.getByRole("alertdialog").getByRole("button", { name: "Delete note" }).click();
	await expect(page.locator(".nn-editor-empty")).toBeVisible();
}

/** Types into the editor by replacing its whole content (matches how the
 * rest of this project's manual verification typed into notes). */
export async function typeInEditor(page: Page, text: string): Promise<void> {
	await editorLocator(page).click();
	await editorLocator(page).fill(text);
}

/** Opens the note, types `title` as its entire content, and waits for the
 * debounced checkpoint to land - at which point the physical file is
 * guaranteed renamed to `${title}.nnote` (see
 * NoteFileService::renameToMatchTitle()), making its WebDAV path
 * predictable for shareNoteViaApi(). This is the real, only reliable way
 * to get a note to a known filename - there's no API that renames a file
 * without going through actual content + a checkpoint. */
export async function setNoteTitleAndWaitForRename(page: Page, fileId: number, title: string): Promise<void> {
	await openNote(page, fileId);
	await typeInEditor(page, title);
	await waitForCheckpointedText(page.request, fileId, title);
}

/** Uploads `filePath` via the real "+ Insert image" UI flow (file chooser,
 * not a raw API call), so this exercises the same insertAnnotatedImage()
 * path a real user's click does. */
export async function insertImageViaUi(page: Page, filePath: string): Promise<void> {
	const fileChooserPromise = page.waitForEvent("filechooser");
	await page.locator(".nn-insert-image").click();
	const fileChooser = await fileChooserPromise;
	await fileChooser.setFiles(filePath);
	await expect(page.locator(".nn-annotated-image__img")).toBeVisible();
	// The annotation toolbar only shows once the image is "selected" (see
	// setSelected() in AnnotatedImageView.ts) - every fixture that goes on
	// to click a toolbar button (drawFreehandViaUi, addTextShapeViaUi, …)
	// relies on this having already happened.
	await page.locator(".nn-annotated-image__wrapper").click();
	await expect(page.locator(".nn-annotated-image__toolbar")).toBeVisible();
}

/** Places a text shape via the real "🔤 Text" mode toggle + a click on the
 * image, then types directly into the inline contenteditable box that
 * appears and clicks elsewhere to commit it - the actual user flow (see
 * startTextEdit() in AnnotatedImageView.ts), not a shortcut into the
 * underlying attrs. `xFrac`/`yFrac` are 0.0-1.0 fractions of the image's
 * own rendered box. */
export async function addTextShapeViaUi(page: Page, xFrac: number, yFrac: number, content: string): Promise<void> {
	await page.locator('.nn-annotated-image__mode-btn[title="Text"]').click();
	const box = await page.locator(".nn-annotated-image__wrapper").boundingBox();
	if (!box) {
		throw new Error("annotatedImage wrapper has no bounding box - is the image visible?");
	}
	await page.mouse.click(box.x + box.width * xFrac, box.y + box.height * yFrac);
	await page.locator(".nn-text-shape-editor").fill(content);
	// Commit by clicking elsewhere on the image wrapper (blur) - matches a
	// real user clicking away rather than pressing some dedicated key.
	await page.mouse.click(box.x + box.width * 0.02, box.y + box.height * 0.02);
}

/**
 * Draws a diagonal freehand stroke via the real "✏️ Freehand" tool
 * toggle, using raw PointerEvent dispatch. (A real `page.mouse` drag also
 * works here now that AnnotationLayer opts out of the image node's native
 * drag-to-reorder - see its own `draggable="false"` - but this was
 * written back when it didn't, and dispatching PointerEvent directly is
 * simpler than orchestrating a multi-step page.mouse sequence anyway, so
 * it was left as is.)
 */
export async function drawFreehandViaUi(page: Page): Promise<void> {
	await page.locator('.nn-annotated-image__mode-btn[title="Freehand"]').click();
	await page.locator(".nn-annotation-layer").evaluate((svg) => {
		const rect = svg.getBoundingClientRect();
		const fire = (type: string, xFrac: number, yFrac: number) => {
			svg.dispatchEvent(
				new PointerEvent(type, {
					bubbles: true,
					cancelable: true,
					clientX: rect.left + rect.width * xFrac,
					clientY: rect.top + rect.height * yFrac,
					pointerId: 1,
					pointerType: "mouse",
					pressure: 0.5,
				}),
			);
		};
		fire("pointerdown", 0.15, 0.15);
		fire("pointermove", 0.4, 0.4);
		fire("pointermove", 0.6, 0.6);
		fire("pointermove", 0.85, 0.85);
		fire("pointerup", 0.85, 0.85);
	});
	// Toggling the tool off afterward isn't required for correctness, just
	// tidiness matching how a real user would leave the toolbar.
	await page.locator('.nn-annotated-image__mode-btn[title="Freehand"]').click();
}

/** Counts rendered shape elements in the note's annotation layer - a
 * simple, reliable way to assert "a shape actually rendered" now that
 * shapes are real SVG elements (individually selectable/movable/
 * deletable), not raster pixels on a flat canvas. */
export async function countAnnotationShapes(page: Page): Promise<number> {
	return page.locator(".nn-annotation-layer .nn-annotation-shape").count();
}

/** Polls the note's checkpointed content via the internal-facing OCS
 * `show` endpoint rather than sleeping a fixed guess at the debounce
 * interval - checkpointing is debounced (~10s idle, see
 * NextcloudPersistence.ts), so this waits only as long as actually
 * needed instead of over- or under-waiting. */
export async function waitForCheckpointedText(request: APIRequestContext, fileId: number, expectedSubstring: string, timeoutMs = 20_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	let lastText = "";
	while (Date.now() < deadline) {
		const res = await request.get(`${OCS_BASE}/notes/${fileId}?format=json`, {
			headers: { "OCS-APIRequest": "true" },
		});
		if (res.ok()) {
			const body = (await res.json()) as OcsEnvelope<{ content: unknown }>;
			lastText = JSON.stringify(body.ocs.data.content);
			if (lastText.includes(expectedSubstring)) {
				return;
			}
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
	}
	throw new Error(`Checkpoint never included "${expectedSubstring}" within ${timeoutMs}ms. Last seen: ${lastText}`);
}
