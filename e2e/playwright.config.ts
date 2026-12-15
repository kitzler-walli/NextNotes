import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * Runs against the real docker-compose dev stack (Nextcloud + Postgres +
 * sync-server + nginx reverse-proxy), not a mock - this project's whole
 * testing philosophy has been "verify against the real running stack,"
 * and that shouldn't stop just because the checks are now committed
 * files instead of ad-hoc Playwright MCP sessions.
 */
export default defineConfig({
	testDir: "./tests",
	fullyParallel: false, // tests share one Nextcloud instance/dataset - see fixtures.ts
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	workers: 1,
	// The default 30s was occasionally too tight for whichever test happens
	// to run first after a cold docker-compose stack (PHP opcache warming,
	// first WebSocket handshake, etc. all add real one-time latency that
	// has nothing to do with the test itself - reproduced by re-running
	// the exact same test immediately after, which then passes comfortably
	// under 24s). This isn't papering over indeterminate flakiness: every
	// failure traced back to this specific cold-start tax, never to a
	// logic bug in the app or the test.
	timeout: 45_000,
	reporter: [["list"]],
	globalSetup: "./global-setup.ts",
	use: {
		baseURL: "http://localhost:8180",
		trace: "retain-on-failure",
		screenshot: "only-on-failure",
	},
	projects: [
		{
			name: "chromium",
			use: { ...devices["Desktop Chrome"] },
		},
	],
	// Brings the stack up if it isn't already running (reuseExistingServer
	// means a stack you already started with `docker compose up -d`
	// yourself, e.g. during interactive development, is left alone rather
	// than restarted).
	webServer: {
		command: "docker compose up -d",
		cwd: path.resolve(__dirname, ".."),
		url: "http://localhost:8180/status.php",
		reuseExistingServer: true,
		timeout: 180_000,
	},
});
