// Copies the native UI bundle into the Apple app's resources (run by
// `pnpm build:native`, and by the Xcode pre-build phase in apps/apple).
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(web, "..", "apps", "apple", "Resources", "web");
mkdirSync(target, { recursive: true });
copyFileSync(join(web, "native", "index.html"), join(target, "index.html"));
copyFileSync(join(web, "..", "nextcloud-app", "js", "nextnotes-native.js"), join(target, "nextnotes-native.js"));
console.log(`Native UI copied to ${target}`);
