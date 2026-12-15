/** Every tag a text shape's content is allowed to contain, mapped to the
 * canonical tag it's rewritten to (so <b>/<strong> both collapse to one
 * form, etc.) - anything else is stripped, keeping only its text. */
const ALLOWED_TAGS: Record<string, string> = {
	b: "strong",
	strong: "strong",
	i: "em",
	em: "em",
	u: "u",
	s: "s",
	strike: "s",
	br: "br",
};

/**
 * Restricts a text shape's content to a tiny, safe set of inline
 * formatting tags (bold/italic/underline/strikethrough/line break),
 * discarding everything else - attributes, styles, scripts, unknown tags.
 *
 * This HTML comes from a real contenteditable box's innerHTML (see
 * startTextEdit() in AnnotatedImageView.ts, which uses document.execCommand
 * for formatting) and is later injected via innerHTML again wherever the
 * shape is rendered (renderShape.ts's "text" case), including on the
 * anonymous public-share page - an unsanitized round-trip would be a
 * stored-XSS hole reachable by any collaborator who can write to a shared
 * note, not just through this editor: a shapes.json asset is a plain
 * upload with no server-side content validation, so a hand-crafted payload
 * could contain anything. Called again at every render site, not just
 * once at authoring time, so it stays safe regardless of where the content
 * actually came from.
 */
export function sanitizeShapeText(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	return sanitizeChildren(doc.body);
}

function sanitizeChildren(node: Node): string {
	let out = "";
	for (const child of Array.from(node.childNodes)) {
		if (child.nodeType === Node.TEXT_NODE) {
			out += escapeText(child.textContent ?? "");
		} else if (child.nodeType === Node.ELEMENT_NODE) {
			const tag = (child as Element).tagName.toLowerCase();
			const mapped = ALLOWED_TAGS[tag];
			if (!mapped) {
				// An unknown/disallowed element (e.g. a pasted <div>/<span>)
				// loses its wrapping tag but keeps its text, rather than
				// silently eating whatever the user typed inside it.
				out += sanitizeChildren(child);
				continue;
			}
			if (mapped === "br") {
				out += "<br>";
				continue;
			}
			out += `<${mapped}>${sanitizeChildren(child)}</${mapped}>`;
		}
	}
	return out;
}

function escapeText(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
