import type { ImapFlow } from "imapflow";
import type { ParsedMail } from "mailparser";
import { describeMailboxes, listNoteFolders, readNotes, headerText } from "./imapSource.js";

/**
 * Read-only survey of the notes on the server - structure only, never note
 * text, so the report can be shared: folders and counts, which HTML
 * elements and attachment types occur, how images are referenced.
 */
export async function analyze(client: ImapFlow): Promise<void> {
	const folders = await listNoteFolders(client);
	if (folders.length === 0) {
		console.log("No Apple Notes found on this server (no messages with X-Uniform-Type-Identifier: com.apple.mail-note).");
		console.log("\nMailboxes on the server (message counts; header names of the first message in notes-like folders):");
		for (const box of await describeMailboxes(client)) {
			console.log(`  ${box.name.padEnd(40)} ${String(box.messages).padStart(6)} messages`);
			if (box.sampleHeaders) {
				console.log(`      content type: ${box.sampleContentType ?? "(none)"}`);
				console.log(`      headers: ${box.sampleHeaders.join(", ")}`);
			}
		}
		return;
	}
	console.log("Folders with notes:");
	for (const folder of folders) {
		console.log(`  ${folder.name.padEnd(40)} ${String(folder.noteCount).padStart(4)} notes`);
	}

	const tags = new Counter();
	const structures = new Counter();
	const attachmentTypes = new Counter();
	const imageRefs = new Counter();
	const objectTypes = new Counter();
	const headers = new Counter();
	const notes: { size: number; date?: Date }[] = [];
	let unreferencedAttachments = 0;
	let largestAttachment = 0;

	for (const folder of folders) {
		for await (const note of readNotes(client, folder)) {
			const mail = note.mail;
			const html = mail.html || "";
			notes.push({ size: note.raw.length, date: mail.date });
			structures.add(structureOf(mail));
			for (const key of mail.headers.keys()) {
				headers.add(key);
			}
			for (const match of html.matchAll(/<([a-zA-Z][a-zA-Z0-9]*)\b/g)) {
				tags.add(match[1].toLowerCase());
			}
			for (const match of html.matchAll(/<img\b[^>]*\bsrc\s*=\s*["']?([a-zA-Z]+):/gi)) {
				imageRefs.add(`img src=${match[1].toLowerCase()}:`);
			}
			for (const match of html.matchAll(/<object\b[^>]*\btype\s*=\s*["']([^"']+)["']/gi)) {
				objectTypes.add(match[1]);
			}
			for (const attachment of mail.attachments) {
				attachmentTypes.add(attachment.contentType);
				largestAttachment = Math.max(largestAttachment, attachment.size);
				const cid = attachment.contentId?.replace(/^<|>$/g, "");
				if (!cid || !html.includes(cid)) {
					unreferencedAttachments += 1;
				}
			}
		}
	}

	const dates = notes.map((n) => n.date).filter((d): d is Date => d instanceof Date).sort((a, b) => a.getTime() - b.getTime());
	console.log(`\n${notes.length} notes, ${formatSize(notes.reduce((sum, n) => sum + n.size, 0))} in total, largest ${formatSize(Math.max(...notes.map((n) => n.size)))}`);
	if (dates.length > 0) {
		console.log(`Dates: ${dates[0].toISOString().slice(0, 10)} … ${dates[dates.length - 1].toISOString().slice(0, 10)}`);
	}
	section("Message structures", structures);
	section("HTML elements", tags);
	section("Image references", imageRefs);
	section("<object> types", objectTypes);
	section("Attachment types", attachmentTypes);
	console.log(`Largest attachment: ${formatSize(largestAttachment)}; attachments not referenced from the text: ${unreferencedAttachments}`);
	section("Headers present", headers);
}

function structureOf(mail: ParsedMail): string {
	const type = headerText(mail, "content-type").split(";")[0] || "(none)";
	const parts = mail.attachments.map((a) => a.contentType).sort();
	return parts.length > 0 ? `${type} [html${mail.html ? "" : " missing"} + ${parts.join(", ")}]` : `${type}${mail.html ? "" : " (no html)"}`;
}

class Counter extends Map<string, number> {
	add(key: string): void {
		this.set(key, (this.get(key) ?? 0) + 1);
	}
}

function section(title: string, counter: Counter): void {
	console.log(`\n${title}:`);
	if (counter.size === 0) {
		console.log("  (none)");
		return;
	}
	for (const [key, count] of [...counter].sort((a, b) => b[1] - a[1])) {
		console.log(`  ${String(count).padStart(5)}  ${key}`);
	}
}

export function formatSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`;
	}
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
