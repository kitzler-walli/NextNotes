// Keeps the translations (src/l10n/*.ts) and the code in step: every
// text the code passes to t()/n() must have an entry, every entry must be
// used, and both sides must name the same {placeholders}. Run by
// `pnpm check:l10n` (part of `pnpm typecheck`); `--keys` lists the texts.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const src = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const STRING = String.raw`"((?:[^"\\\n]|\\.)*)"`;

function sourceFiles(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) {
			return name === "l10n" ? [] : sourceFiles(path);
		}
		return name.endsWith(".ts") && name !== "i18n.ts" ? [path] : [];
	});
}

const unescape = (literal) => JSON.parse(`"${literal}"`);
const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");

const used = new Map();
const problems = [];
for (const file of sourceFiles(src)) {
	const code = readFileSync(file, "utf8");
	const where = relative(src, file);
	for (const match of code.matchAll(new RegExp(String.raw`(?<![\w.])t\(\s*${STRING}`, "g"))) {
		used.set(unescape(match[1]), where);
	}
	for (const match of code.matchAll(new RegExp(String.raw`(?<![\w.])n\(\s*${STRING},\s*${STRING}`, "g"))) {
		used.set(unescape(match[1]), where);
		used.set(unescape(match[2]), where);
	}
	// A text that isn't a plain "…" literal can't be checked (or found by a translator).
	for (const match of code.matchAll(/(?<![\w.])[tn]\(\s*([^"\s)])/g)) {
		const line = code.slice(0, match.index).split("\n").length;
		problems.push(`${where}:${line}: t()/n() needs a plain "…" text as its first argument`);
	}
}

if (process.argv.includes("--keys")) {
	console.log(JSON.stringify([...used.keys()], null, "\t"));
	process.exit(0);
}

for (const name of readdirSync(join(src, "l10n")).filter((file) => file.endsWith(".ts"))) {
	const code = readFileSync(join(src, "l10n", name), "utf8");
	const entries = new Map();
	for (const match of code.matchAll(new RegExp(String.raw`^\s*${STRING}:\s*${STRING},?\s*$`, "gm"))) {
		const key = unescape(match[1]);
		if (entries.has(key)) {
			problems.push(`${name}: "${key}" is there twice`);
		}
		entries.set(key, unescape(match[2]));
	}
	for (const [key, where] of used) {
		if (!entries.has(key)) {
			problems.push(`${name}: no translation for "${key}" (${where})`);
		} else if (placeholders(key) !== placeholders(entries.get(key))) {
			problems.push(`${name}: placeholders differ for "${key}"`);
		} else if (entries.get(key).trim() === "") {
			problems.push(`${name}: empty translation for "${key}"`);
		}
	}
	for (const key of entries.keys()) {
		if (!used.has(key)) {
			problems.push(`${name}: "${key}" isn't used in the code any more`);
		}
	}
	console.log(`${name}: ${entries.size} translations, ${used.size} texts in the code`);
}

if (problems.length > 0) {
	console.error(problems.join("\n"));
	process.exit(1);
}
