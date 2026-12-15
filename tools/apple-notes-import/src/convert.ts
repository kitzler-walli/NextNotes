import { generateJSON } from "@tiptap/html";
import type { JSONContent } from "@tiptap/core";
import { createExtensions } from "@nextnotes/shared";
import { imageSize } from "image-size";
import type { ParsedMail, Attachment } from "mailparser";

/** An image or file of the note, uploaded before the content is set. */
export interface Upload {
	kind: "asset" | "attachment";
	filename: string;
	mimeType: string;
	data: Buffer;
}

export interface ConvertedNote {
	/** The editor document; image/attachment srcs are "upload:<index into uploads>". */
	doc: JSONContent;
	uploads: Upload[];
	createdAt?: Date;
	modifiedAt?: Date;
}

/** Image types the editor shows inline (same list as web/src/extensions/pasteFiles.ts) -
 * anything else, e.g. HEIC or TIFF, becomes an attachment. */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp"]);

const EXTENSIONS = createExtensions();

/**
 * Converts an Apple Notes IMAP message to a NextNotes document. The HTML
 * goes through the editor's own schema (@tiptap/html + createExtensions),
 * which already maps Apple's markup: <div> lines to paragraphs, headings,
 * lists, bold/italic/underline/strike, <pre> blocks, tables; font/size
 * styling and link targets are dropped (NextNotes has neither), the text
 * stays. Images and files - <object data="cid:…">, <img src="cid:…">, or
 * inline data: images - become placeholders for uploads.
 */
export function convertNote(mail: ParsedMail): ConvertedNote {
	const uploads: Upload[] = [];
	const byCid = new Map<string, Attachment>();
	for (const attachment of mail.attachments) {
		const cid = attachment.contentId?.replace(/^<|>$/g, "");
		if (cid) {
			byCid.set(cid, attachment);
		}
	}
	const used = new Set<Attachment>();
	const placeholderFor = (attachment: Attachment): string => {
		used.add(attachment);
		return placeholder(uploads, uploadOf(attachment, mail));
	};

	let html = mail.html || (mail.text ? `<pre>${escapeHtml(mail.text)}</pre>` : "");
	html = html
		.replace(/<head\b[\s\S]*?<\/head>/i, "")
		.replace(/<object\b[^>]*\bdata\s*=\s*["']cid:([^"']+)["'][^>]*>[\s\S]*?<\/object>/gi, (whole, cid: string) => {
			const attachment = byCid.get(cid);
			return attachment ? placeholderFor(attachment) : "";
		})
		.replace(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi, (whole, src: string) => {
			if (src.startsWith("cid:")) {
				const attachment = byCid.get(src.slice(4));
				return attachment ? placeholderFor(attachment) : "";
			}
			const data = /^data:([^;,]+);base64,(.*)$/s.exec(src);
			if (data) {
				const mimeType = data[1].toLowerCase();
				const extension = mimeType.split("/")[1]?.replace("jpeg", "jpg") ?? "bin";
				return placeholder(uploads, { kind: "asset", filename: `image.${extension}`, mimeType, data: Buffer.from(data[2], "base64") });
			}
			// Remote images: not kept (the note would depend on a foreign server).
			return "";
		})
		// Apple writes an empty line as "<div><br></div>" - an empty paragraph
		// (an empty <div> alone would be dropped by the parser).
		.replace(/<div\b[^>]*>\s*<br\s*\/?>\s*<\/div>/gi, "<p></p>")
		// ...and ends lines with a <br> ("<div>text<br></div>"), which would
		// become a trailing line break inside the paragraph.
		.replace(/<br\s*\/?>(\s*<\/(?:div|p|li|h[1-6]|td|th)>)/gi, "$1");

	// Files that aren't referenced from the text still belong to the note.
	for (const attachment of mail.attachments) {
		if (!used.has(attachment)) {
			html += placeholderFor(attachment);
		}
	}

	const doc = generateJSON(html, EXTENSIONS) as JSONContent;
	const createdHeader = mail.headers.get("x-mail-created-date");
	const createdAt = createdHeader instanceof Date ? createdHeader : typeof createdHeader === "string" ? new Date(createdHeader) : undefined;
	return {
		doc: ensureContent(doc, mail.subject),
		uploads,
		createdAt: createdAt && !Number.isNaN(createdAt.getTime()) ? createdAt : undefined,
		modifiedAt: mail.date,
	};
}

function uploadOf(attachment: Attachment, mail: ParsedMail): Upload {
	const mimeType = attachment.contentType.toLowerCase();
	let filename = attachment.filename?.trim();
	if (!filename) {
		filename = mimeType === "message/rfc822" ? `${mail.subject?.trim() || "Attached email"}.eml` : `attachment.${mimeType.split("/")[1] ?? "bin"}`;
	}
	const inline = INLINE_IMAGE_TYPES.has(mimeType) && dimensions(attachment.content) !== null;
	return { kind: inline ? "asset" : "attachment", filename, mimeType, data: attachment.content };
}

/** Adds the upload and returns the element the editor schema parses into an image or attachment node. */
function placeholder(uploads: Upload[], upload: Upload): string {
	const index = uploads.push(upload) - 1;
	const size = upload.kind === "asset" ? dimensions(upload.data) : null;
	if (upload.kind === "asset" && size) {
		return `<div data-type="annotatedImage" data-src="upload:${index}" data-intrinsic-width="${size.width}" data-intrinsic-height="${size.height}"></div>`;
	}
	upload.kind = "attachment";
	return `<div data-type="fileAttachment" data-src="upload:${index}" data-filename="${escapeHtml(upload.filename)}" data-size="${upload.data.length}"></div>`;
}

function dimensions(data: Buffer): { width: number; height: number } | null {
	try {
		const size = imageSize(data);
		return size.width && size.height ? { width: size.width, height: size.height } : null;
	} catch {
		return null;
	}
}

/** A note whose body is empty (or only images) still needs a first line as its title. */
function ensureContent(doc: JSONContent, subject: string | undefined): JSONContent {
	const content = doc.content ?? [];
	const firstText = content.find((node) => JSON.stringify(node).includes('"type":"text"'));
	if (firstText) {
		return doc;
	}
	const title = subject?.trim() || "Imported note";
	return { ...doc, content: [{ type: "paragraph", content: [{ type: "text", text: title }] }, ...content] };
}

/** Replaces the "upload:<n>" srcs with the uploaded files' URLs. */
export function withUploadUrls(doc: JSONContent, urls: string[]): JSONContent {
	const visit = (node: JSONContent): JSONContent => {
		const src = node.attrs?.src;
		const next: JSONContent = { ...node };
		if (typeof src === "string" && src.startsWith("upload:")) {
			next.attrs = { ...node.attrs, src: urls[Number(src.slice(7))] };
		}
		if (node.content) {
			next.content = node.content.map(visit);
		}
		return next;
	};
	return visit(doc);
}

function escapeHtml(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
