/**
 * A fileAttachment node's `src` attr lives in content.json - the same
 * document data a malicious collaborator with write access (or anyone
 * hitting the note API directly) can set arbitrarily, independent of
 * this app's own UI, which only ever writes a same-origin, root-relative
 * OCS/public-share path here (see insertFileAttachment.ts /
 * PublicShareTemplateProvider::rewriteAssetReferences()). Without this
 * check, rendering an attacker-crafted `src` straight into `<a href>`
 * would let a "download this file" chip actually be a `javascript:`/
 * `data:` URL that runs in the viewer's session on click, or a
 * protocol-relative/absolute URL pointing at an external phishing page
 * disguised as this note's own attachment.
 *
 * Only a root-relative path (starts with exactly one `/`, not `//` -
 * `//evil.com/x` is a protocol-relative *absolute* URL despite starting
 * with a slash) is accepted; anything else - `javascript:`, `data:`,
 * `https://...`, `//...` - becomes an inert `#` instead.
 *
 * The second character is checked too, not just "not a second /": a
 * browser's URL parser normalizes a leading backslash the same as a
 * forward slash when locating the authority section, so `/\evil.com`
 * would still be reinterpreted as the protocol-relative `//evil.com` at
 * click time despite passing a plain `!startsWith("//")` check.
 */
export function safeAttachmentHref(src: string): string {
	if (typeof src === "string" && /^\/[^/\\]/.test(src)) {
		return src;
	}
	return "#";
}
