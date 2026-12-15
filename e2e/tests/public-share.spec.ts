import path from "node:path";
import { adminStatePath } from "../global-setup";
import { test, expect, anonymousContext, addTextShapeViaUi, countAnnotationShapes, createNoteViaApi, deleteNoteViaApi, drawFreehandViaUi, insertImageViaUi, setNoteTitleAndWaitForRename, shareNoteViaApi, waitForCheckpointedText } from "../fixtures";

const TEST_IMAGE_PATH = path.join(__dirname, "..", "fixtures-data", "test-image.png");

test.use({ storageState: adminStatePath });

test("an anonymous visitor with a public link sees the note's content read-only", async ({ page, browser }) => {
	// Single line doing double duty as both the note's only content and
	// its title (title = first line of content, Apple-Notes-style - see
	// DocumentTextExtractor.php) - keeps the physical filename this test
	// shares by predictable, since NoteFileService::renameToMatchTitle()
	// derives it from actual checkpointed content, not from create()'s
	// title param (see setNoteTitleAndWaitForRename()'s own docblock).
	const bodyText = `Public share test ${Date.now()} - visible to an anonymous visitor`;
	const note = await createNoteViaApi(page.request);
	await setNoteTitleAndWaitForRename(page, note.fileId, bodyText);

	// shareType=3 is a public link; permissions=1 (read-only) matches what
	// PublicShareTemplateProvider actually supports today - see its own
	// docblock on why editing isn't offered to anonymous visitors.
	const share = await shareNoteViaApi(page.request, { path: `/Notes/${bodyText}.nnote`, shareType: 3, permissions: 1 });
	expect(share.token).toBeTruthy();

	// A separate, fully unauthenticated context - the whole point of this
	// test is verifying behavior with NO Nextcloud session at all.
	const anonContext = await anonymousContext(browser);
	const anonPage = await anonContext.newPage();
	await anonPage.goto(`/s/${share.token}`);

	await expect(anonPage.locator(".ProseMirror")).toHaveAttribute("contenteditable", "false");
	await expect(anonPage.locator(".ProseMirror")).toContainText(bodyText);
	await expect(anonPage.locator(".nn-public-view__banner")).toBeVisible();
	// The page title should reflect the note's own (derived) title, not
	// Nextcloud's generic default or the raw .nnote filename - see
	// PublicShareTemplateProvider's setParams(['pageTitle' => ...]).
	await expect(anonPage).toHaveTitle(new RegExp(bodyText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

	await anonContext.close();
	await deleteNoteViaApi(page.request, note.fileId);
});

test("an anonymous visitor sees the note's image, text label, and shape annotations", async ({ page, browser }) => {
	// Previously a known, disclosed gap: AssetController required a
	// logged-in session, so images/shapes never loaded for an anonymous
	// visitor at all - see PublicShareTemplateProvider::rewriteAssetReferences()
	// and PublicAssetController.php, which this test guards against regressing.
	const title = `Public asset test ${Date.now()}`;
	const note = await createNoteViaApi(page.request);
	await setNoteTitleAndWaitForRename(page, note.fileId, title);

	await insertImageViaUi(page, TEST_IMAGE_PATH);
	await addTextShapeViaUi(page, 0.3, 0.4, "PUBLIC-ASSET-TEST label");
	await drawFreehandViaUi(page);
	expect(await countAnnotationShapes(page)).toBeGreaterThan(0);

	// Both the text label and the freehand stroke land in the same
	// debounced checkpoint as everything else - wait for the shapes upload
	// specifically (arrives last, triggered by the draw above), which
	// guarantees the text label (set synchronously before it) is in too.
	await waitForCheckpointedText(page.request, note.fileId, '"shapesRef":"');

	const share = await shareNoteViaApi(page.request, { path: `/Notes/${title}.nnote`, shareType: 3, permissions: 1 });
	expect(share.token).toBeTruthy();

	const anonContext = await anonymousContext(browser);
	const anonPage = await anonContext.newPage();
	await anonPage.goto(`/s/${share.token}`);

	const img = anonPage.locator(".nn-annotated-image__img");
	await expect(img).toBeVisible();
	const imgSrc = await img.getAttribute("src");
	// Rewritten to PublicAssetController's token-scoped route, not the
	// authenticated OCS endpoint the editor itself uses.
	expect(imgSrc).toContain(`/public/${share.token}/assets/asset/`);
	const imgResponse = await anonPage.request.get(imgSrc!);
	expect(imgResponse.ok()).toBeTruthy();

	await expect(anonPage.locator(".nn-annotation-shape__text")).toHaveText("PUBLIC-ASSET-TEST label");

	expect(await countAnnotationShapes(anonPage)).toBeGreaterThan(0);

	await anonContext.close();
	await deleteNoteViaApi(page.request, note.fileId);
});

test("a password-protected public link serves the note's assets only after the password was entered", async ({ page, browser }) => {
	const title = `Protected asset test ${Date.now()}`;
	const password = `nn-Share-${Date.now()}-pw!`;
	const note = await createNoteViaApi(page.request);
	await setNoteTitleAndWaitForRename(page, note.fileId, title);
	await insertImageViaUi(page, TEST_IMAGE_PATH);
	await waitForCheckpointedText(page.request, note.fileId, '"annotatedImage"');

	const ownerSrc = await page.locator(".nn-annotated-image__img").getAttribute("src");
	const assetId = ownerSrc!.match(/\/assets\/asset\/([^/?]+)/)![1];

	const share = await shareNoteViaApi(page.request, { path: `/Notes/${title}.nnote`, shareType: 3, permissions: 1, password });
	expect(share.token).toBeTruthy();
	const assetUrl = `/index.php/apps/nextnotes/public/${share.token}/assets/asset/${assetId}`;

	const anonContext = await anonymousContext(browser);
	const anonPage = await anonContext.newPage();

	// Knowing the link (and so the token) must not be enough.
	expect((await anonContext.request.get(assetUrl)).status()).toBe(404);

	await anonPage.goto(`/s/${share.token}`);
	await anonPage.locator('input[type="password"]').fill(password);
	await anonPage.locator('input[type="password"]').press("Enter");

	await expect(anonPage.locator(".nn-annotated-image__img")).toBeVisible();
	expect((await anonContext.request.get(assetUrl)).ok()).toBeTruthy();

	// Another visitor who hasn't entered the password is still locked out.
	const otherContext = await anonymousContext(browser);
	expect((await otherContext.request.get(assetUrl)).status()).toBe(404);

	await otherContext.close();
	await anonContext.close();
	await deleteNoteViaApi(page.request, note.fileId);
});
