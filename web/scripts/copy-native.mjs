// Copies the native UI bundle into the Apple app's resources (run by
// `pnpm build:native`, and by the Xcode pre-build phase in apps/apple).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = join(web, "..", "apps", "apple", "Resources", "web");
mkdirSync(target, { recursive: true });
copyFileSync(join(web, "native", "index.html"), join(target, "index.html"));
copyFileSync(join(web, "..", "nextcloud-app", "js", "nextnotes-native.js"), join(target, "nextnotes-native.js"));

// The licence notices of every library that is actually inside the bundle
// (taken from its source map), shown in the apps under Display settings →
// "Open-source licences". MIT, BSD and Apache all ask for exactly this.
const map = JSON.parse(readFileSync(join(web, "..", "nextcloud-app", "js", "nextnotes-native.js.map"), "utf8"));
const packages = new Map();
for (const source of map.sources) {
	const match = /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)\//.exec(source);
	if (!match || match[1].startsWith("@nextnotes/")) {
		continue;
	}
	const name = match[1];
	if (packages.has(name)) {
		continue;
	}
	const pnpmDir = /node_modules\/\.pnpm\/[^/]+\/node_modules\//.exec(source);
	const candidates = [pnpmDir && join(web, "..", pnpmDir[0], name), join(web, "node_modules", name), join(web, "..", "node_modules", name)].filter(Boolean);
	const dir = candidates.find((candidate) => existsSync(join(candidate, "package.json")));
	if (!dir) {
		throw new Error(`Can't find the package folder of bundled library ${name}`);
	}
	const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	const licenceFile = readdirSync(dir).find((file) => /^(licen[sc]e|copying)(\.|$)/i.test(file));
	packages.set(name, {
		version: manifest.version,
		licence: typeof manifest.license === "string" ? manifest.license : "see below",
		text: licenceFile ? readFileSync(join(dir, licenceFile), "utf8").trim() : "",
	});
}
// Copyleft code from others must not be in an App Store build.
const copyleft = [...packages].filter(([, info]) => /GPL/i.test(info.licence));
if (copyleft.length > 0) {
	throw new Error(`Copyleft-licensed libraries in the native bundle: ${copyleft.map(([name, info]) => `${name} (${info.licence})`).join(", ")}`);
}
const names = [...packages.keys()].sort((a, b) => a.localeCompare(b));
const notices = [
	"NextNotes is free software under the GNU Affero General Public License, version 3 or later.",
	"Source code: https://github.com/kitzler-walli/NextNotes",
	"",
	"NextNotes is an independent project. It is not affiliated with Nextcloud GmbH; Nextcloud is a trademark of Nextcloud GmbH.",
	"",
	"It includes the following open-source libraries:",
	"",
	...names.map((name) => `${name} ${packages.get(name).version} (${packages.get(name).licence})`),
	...names.flatMap((name) => ["", "=".repeat(72), `${name} ${packages.get(name).version}`, "=".repeat(72), "", packages.get(name).text || `Licence: ${packages.get(name).licence}`]),
	"",
].join("\n");
writeFileSync(join(target, "licenses.txt"), notices);
console.log(`Native UI copied to ${target} (${names.length} libraries in licenses.txt)`);
