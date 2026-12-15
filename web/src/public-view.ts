import { Editor, type JSONContent } from "@tiptap/core";
import { createExtensions } from "@nextnotes/shared";
import { loadState } from "./initialState";
import { createPublicAnnotatedImageNode } from "./extensions/annotatedImage/PublicAnnotatedImageNode";
import { createPublicFileAttachmentNode } from "./extensions/fileAttachment/PublicFileAttachmentNode";
import "./style.css";
import { t } from "./i18n";

/**
 * Read-only rendering for an anonymous public-link visitor (see
 * PublicShareTemplateProvider.php) - no Yjs/Hocuspocus at all, since our
 * whole collaboration auth model assumes a logged-in Nextcloud uid
 * throughout. Uses the Public* node variants (not the plain shared
 * schema, nor the fully-interactive editing ones) so images/shapes/pins
 * and file attachments actually render here: the server already rewrote
 * each one's `src` to a token-scoped public endpoint, and an image's
 * `shapesRef` into an inline `shapes` array (see
 * PublicShareTemplateProvider::rewriteAssetReferences()).
 */
const root = document.getElementById("nextnotes-public-app");
if (root) {
	// contenteditable="false" already blocks edits at the DOM level; this
	// badge is the only thing that actually tells an anonymous visitor
	// that's the case, rather than leaving them to infer it from a subtly
	// different background shade.
	const banner = document.createElement("div");
	banner.className = "nn-public-view__banner";
	banner.textContent = `\u{1F441} ${t("View only")}`;
	root.appendChild(banner);

	const mount = document.createElement("div");
	root.appendChild(mount);

	const contentJson = loadState<JSONContent>("nextnotes", "publicContentJson", { type: "doc", content: [] });
	new Editor({
		element: mount,
		extensions: createExtensions({
			annotatedImageExtension: createPublicAnnotatedImageNode(),
			fileAttachmentExtension: createPublicFileAttachmentNode(),
		}),
		content: contentJson,
		editable: false,
	});
}
