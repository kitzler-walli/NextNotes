import { adminStatePath } from "../global-setup";
import { test, expect, anonymousContext } from "../fixtures";

test.use({ storageState: adminStatePath });

// Read-only against the dev stack on purpose: it never creates a secret
// or saves a different address, which would cut the running sync server
// off from the app.
test("the administration settings show the state of each setup step", async ({ page }) => {
	await page.goto("/settings/admin/nextnotes");

	const admin = page.locator("#nextnotes-admin");
	const status = (n: number) => admin.locator(".nn-admin__step").nth(n).locator(".nn-admin__status");
	await expect(admin.locator(".nn-admin__step")).toHaveCount(4);
	await expect(status(0)).toHaveText("Set");
	await expect(status(1)).toHaveText("Set");
	await expect(admin.locator(".nn-admin__url")).toHaveValue("/hocuspocus");
	await expect(status(2)).toHaveText("Sync server reachable", { timeout: 15000 });
	await expect(status(3)).toHaveText("Registered");
	// The secret itself is never sent to the page.
	await expect(admin.locator(".nn-admin__secret")).toHaveCount(0);

	await admin.locator(".nn-admin__url").fill("https://cloud.example.com/notes-sync");
	await admin.getByRole("button", { name: "Save" }).click();
	await expect(status(1)).toContainText("Enter a path on this server");
});

test("the settings endpoints are for administrators only", async ({ browser }) => {
	const anon = await anonymousContext(browser);
	const res = await anon.request.post("/index.php/apps/nextnotes/admin/secret");
	expect(res.ok()).toBeFalsy();
	await anon.close();
});
