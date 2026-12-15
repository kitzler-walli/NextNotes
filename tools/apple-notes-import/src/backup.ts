import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ImapFlow } from "imapflow";
import type { Attachment, ParsedMail } from "mailparser";
import { readNotes, type AppleNote, type NoteFolder } from "./imapSource.js";
import { formatSize } from "./analyze.js";

export interface BackupOptions {
	folders: NoteFolder[];
	outDir: string;
}

interface IndexEntry {
	folder: string;
	title: string;
	modified?: Date;
	html: string;
	attachments: number;
}

/**
 * Writes every note of the given folders to disk - read-only on the server:
 * - <folder>/<name>.eml   the note's original message, byte for byte
 *   (lossless: can go back onto an IMAP server or into any mail client)
 * - <folder>/<name>.html  a readable copy; its images and files are in
 *   <folder>/<name>_files/, referenced from the page
 * - index.html            every note by folder, with dates and links
 * File names are "<modified date> <title> <id>", so a second run into the
 * same directory replaces files instead of adding copies.
 */
export async function backupNotes(imap: ImapFlow, options: BackupOptions): Promise<void> {
	const entries: IndexEntry[] = [];
	let bytes = 0;
	for (const folder of options.folders) {
		const dir = path.join(options.outDir, ...folder.name.split("/").map(safeName));
		fs.mkdirSync(dir, { recursive: true });
		console.log(`${folder.name} (${folder.noteCount} notes)`);
		for await (const note of readNotes(imap, folder)) {
			const base = noteFileName(note);
			fs.writeFileSync(path.join(dir, `${base}.eml`), note.raw);
			const attachments = writeReadableCopy(note.mail, dir, base);
			bytes += note.raw.length;
			entries.push({
				folder: folder.name,
				title: title(note.mail),
				modified: note.mail.date,
				html: path.relative(options.outDir, path.join(dir, `${base}.html`)).split(path.sep).map(encodeURIComponent).join("/"),
				attachments,
			});
		}
	}
	fs.writeFileSync(path.join(options.outDir, "index.html"), indexPage(entries));
	console.log(`\n${entries.length} notes (${formatSize(bytes)}) backed up to ${path.resolve(options.outDir)}`);
	console.log(`Open ${path.resolve(options.outDir, "index.html")} to browse them.`);
}

/** Writes <base>.html plus its attachments; returns the number of attachments. */
function writeReadableCopy(mail: ParsedMail, dir: string, base: string): number {
	const filesDir = `${base}_files`;
	const cidToFile = new Map<string, string>();
	const used = new Set<string>();
	mail.attachments.forEach((attachment, index) => {
		fs.mkdirSync(path.join(dir, filesDir), { recursive: true });
		let name = safeName(attachmentName(attachment, index, mail));
		for (let n = 2; used.has(name.toLowerCase()); n++) {
			name = safeName(`${n} ${attachmentName(attachment, index, mail)}`);
		}
		used.add(name.toLowerCase());
		fs.writeFileSync(path.join(dir, filesDir, name), attachment.content);
		const cid = attachment.contentId?.replace(/^<|>$/g, "");
		if (cid) {
			cidToFile.set(cid, `${encodeURIComponent(filesDir)}/${encodeURIComponent(name)}`);
		}
	});

	let body = mail.html || `<pre>${escapeHtml(mail.text ?? "")}</pre>`;
	body = body
		.replace(/<head\b[\s\S]*?<\/head>/i, "")
		.replace(/<\/?(html|body)\b[^>]*>/gi, "")
		.replace(/<img\b([^>]*)\bsrc\s*=\s*["']cid:([^"']+)["']/gi, (whole, before: string, cid: string) =>
			cidToFile.has(cid) ? `<img${before}src="${cidToFile.get(cid)}"` : whole,
		)
		.replace(/<object\b[^>]*\bdata\s*=\s*["']cid:([^"']+)["'][^>]*>[\s\S]*?<\/object>/gi, (whole, cid: string) => {
			const file = cidToFile.get(cid);
			if (!file) {
				return "";
			}
			const label = escapeHtml(decodeURIComponent(file.split("/").pop() ?? "file"));
			return /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(file) ? `<img src="${file}" alt="${label}">` : `<a class="file" href="${file}">📎 ${label}</a>`;
		});
	// Files the text doesn't show (or not referenced at all) are listed below it.
	const unreferenced = fs.existsSync(path.join(dir, filesDir))
		? fs
				.readdirSync(path.join(dir, filesDir))
				.map((name) => `${encodeURIComponent(filesDir)}/${encodeURIComponent(name)}`)
				.filter((file) => !body.includes(file))
		: [];
	const attachmentList =
		unreferenced.length > 0
			? `<hr><p>Attachments:</p><ul>${unreferenced.map((file) => `<li><a href="${file}">${escapeHtml(decodeURIComponent(file.split("/").pop() ?? ""))}</a></li>`).join("")}</ul>`
			: "";
	const meta = [mail.date ? `Modified ${mail.date.toLocaleString()}` : "", headerDate(mail) ? `created ${headerDate(mail)!.toLocaleString()}` : ""].filter(Boolean).join(", ");
	fs.writeFileSync(
		path.join(dir, `${base}.html`),
		`<!doctype html><meta charset="utf-8"><title>${escapeHtml(title(mail))}</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:48rem;margin:2rem auto;padding:0 1rem}img{max-width:100%}.meta{color:#666;font-size:13px}a.file{display:inline-block;padding:.3rem .6rem;border:1px solid #ccc;border-radius:6px;text-decoration:none}</style>
<p class="meta">${escapeHtml(meta)}</p>
${body}
${attachmentList}
`,
	);
	return mail.attachments.length;
}

function noteFileName(note: AppleNote): string {
	const date = note.mail.date ? note.mail.date.toISOString().slice(0, 10) : "undated";
	// Short, stable and unique per note (ids can share prefixes).
	const id = crypto.createHash("sha1").update(note.id).digest("hex").slice(0, 8);
	return safeName(`${date} ${title(note.mail).slice(0, 80)} ${id}`);
}

function title(mail: ParsedMail): string {
	return (mail.subject ?? "").split(/\r?\n/)[0].trim() || "Untitled";
}

function attachmentName(attachment: Attachment, index: number, mail: ParsedMail): string {
	if (attachment.filename?.trim()) {
		return attachment.filename.trim();
	}
	if (attachment.contentType === "message/rfc822") {
		return `${title(mail)}.eml`;
	}
	return `attachment-${index + 1}.${attachment.contentType.split("/")[1] ?? "bin"}`;
}

function headerDate(mail: ParsedMail): Date | undefined {
	const value = mail.headers.get("x-mail-created-date");
	const date = value instanceof Date ? value : typeof value === "string" ? new Date(value) : undefined;
	return date && !Number.isNaN(date.getTime()) ? date : undefined;
}

/** A file or folder name that's valid on macOS, Windows and Linux. */
export function safeName(name: string): string {
	const clean = name
		.replace(/[\\/:*?"<>|\x00-\x1F]/g, "_")
		.replace(/\s+/g, " ")
		.trim()
		.replace(/^\.+/, "_")
		.replace(/[. ]+$/, "");
	return clean || "_";
}

function indexPage(entries: IndexEntry[]): string {
	const byFolder = new Map<string, IndexEntry[]>();
	for (const entry of entries) {
		byFolder.set(entry.folder, [...(byFolder.get(entry.folder) ?? []), entry]);
	}
	const sections = [...byFolder]
		.map(([folder, list]) => {
			const rows = list
				.sort((a, b) => (b.modified?.getTime() ?? 0) - (a.modified?.getTime() ?? 0))
				.map(
					(e) =>
						`<tr><td><a href="${e.html}">${escapeHtml(e.title)}</a></td><td>${e.modified ? e.modified.toISOString().slice(0, 10) : ""}</td><td>${e.attachments || ""}</td></tr>`,
				)
				.join("\n");
			return `<h2>${escapeHtml(folder)} <small>(${list.length})</small></h2>\n<table><tr><th>Note</th><th>Modified</th><th>Files</th></tr>\n${rows}\n</table>`;
		})
		.join("\n");
	return `<!doctype html><meta charset="utf-8"><title>Apple Notes backup</title>
<style>body{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:60rem;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.2rem .6rem;border-bottom:1px solid #eee}small{color:#666;font-weight:normal}</style>
<h1>Apple Notes backup</h1>
<p>${entries.length} notes, backed up ${new Date().toLocaleString()}. Each note is also kept as its original .eml file next to the .html copy.</p>
${sections}
`;
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
