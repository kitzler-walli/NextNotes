import path from "node:path";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { chromium, type FullConfig } from "@playwright/test";

const BASE_URL = "http://localhost:8180";
const REPO_ROOT = path.resolve(__dirname, "..");

export const ADMIN_USER = "admin";
export const ADMIN_PASSWORD = "admin_dev_password";
export const BOB_USER = "bob";
export const BOB_PASSWORD = "bob_dev_password";

export const AUTH_DIR = path.join(__dirname, ".auth");
export const adminStatePath = path.join(AUTH_DIR, "admin.json");
export const bobStatePath = path.join(AUTH_DIR, "bob.json");

/**
 * docker-compose.yml only provisions "admin" (via NEXTCLOUD_ADMIN_USER/
 * PASSWORD) - "bob" is a fixture this suite needs for every multi-user
 * scenario (sharing, live collaboration, permission enforcement), so it
 * has to be created here. Uses `occ` (a CLI command inside the container)
 * rather than the OCS Provisioning API's HTTP endpoint deliberately: see
 * generateAppPassword()'s docblock for why anything going through
 * Nextcloud's web/session auth layer during setup turned out to be
 * unreliable in this environment - occ bypasses that layer entirely.
 * Idempotent: `occ user:add` on an existing user exits non-zero with
 * "already exists" in its output, which is treated as success.
 */
function ensureUserExists(username: string, password: string): void {
	try {
		execFileSync("docker", ["compose", "-f", "docker-compose.yml", "exec", "-T", "-e", "NC_PASS", "nextcloud", "php", "occ", "user:add", "--password-from-env", username], {
			cwd: REPO_ROOT,
			env: { ...process.env, NC_PASS: password },
			stdio: "pipe",
		});
	} catch (error) {
		const output = String((error as { stdout?: Buffer; stderr?: Buffer }).stdout ?? "") + String((error as { stdout?: Buffer; stderr?: Buffer }).stderr ?? "");
		if (!output.includes("already exists")) {
			throw error;
		}
	}
}

/**
 * Generates a real Nextcloud app password via occ, the same mechanism
 * this app's own native-client design (Login Flow v2 -> app password ->
 * Basic Auth) already relies on - see the project's own architecture
 * notes on why that's the chosen native-auth approach.
 *
 * This is used here (rather than the account's own raw password) because
 * of a real, reproducible finding while building this suite: presenting
 * a raw account password via HTTP Basic Auth to establish a browser
 * session worked for the *first* such login in a run, but a second one
 * (whether for the same user again, a different user, or even just an
 * unrelated OCS Provisioning API call using the same credentials)
 * reliably produced a session that looked fine at creation time (200 OK,
 * cookies set) but was already invalid the moment it was reused -
 * confirmed with isolated repros varying ordering, delays, and which
 * credential was reused. Generating a distinct real app password per
 * user and using *that* for Basic Auth instead made every combination
 * reliable, which also makes sense: app passwords are Nextcloud's actual
 * supported mechanism for a persistent, non-interactive authenticated
 * session, unlike presenting the raw account password outside the
 * interactive login form.
 */
function generateAppPassword(username: string, password: string): string {
	const output = execFileSync(
		"docker",
		["compose", "-f", "docker-compose.yml", "exec", "-T", "-e", "NC_PASS", "nextcloud", "php", "occ", "user:add-app-password", "--password-from-env", "--name=e2e-suite", username],
		{ cwd: REPO_ROOT, env: { ...process.env, NC_PASS: password }, encoding: "utf8" },
	);
	const match = /app password:\s*\n?(\S+)/.exec(output);
	if (!match) {
		throw new Error(`Could not parse app password for "${username}" from occ output: ${output}`);
	}
	return match[1];
}

async function saveLoginState(username: string, appPassword: string, storageStatePath: string): Promise<void> {
	const browser = await chromium.launch();
	const context = await browser.newContext();
	await context.setExtraHTTPHeaders({
		Authorization: `Basic ${Buffer.from(`${username}:${appPassword}`).toString("base64")}`,
	});
	const page = await context.newPage();
	const response = await page.goto(`${BASE_URL}/apps/nextnotes/`);
	if (!response?.ok()) {
		throw new Error(`Fixture login failed for "${username}": HTTP ${response?.status()}`);
	}
	// Cookies alone (no Authorization header) must be enough for
	// subsequent requests, since storageState only persists cookies/
	// localStorage, not custom headers - test specs never set this header.
	await context.setExtraHTTPHeaders({});
	await context.storageState({ path: storageStatePath });
	await browser.close();
}

export default async function globalSetup(_config: FullConfig): Promise<void> {
	fs.mkdirSync(AUTH_DIR, { recursive: true });

	ensureUserExists(BOB_USER, BOB_PASSWORD);

	const adminAppPassword = generateAppPassword(ADMIN_USER, ADMIN_PASSWORD);
	const bobAppPassword = generateAppPassword(BOB_USER, BOB_PASSWORD);

	await saveLoginState(ADMIN_USER, adminAppPassword, adminStatePath);
	await saveLoginState(BOB_USER, bobAppPassword, bobStatePath);
}
