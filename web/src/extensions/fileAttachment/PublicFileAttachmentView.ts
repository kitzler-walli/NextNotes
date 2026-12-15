import type { NodeViewRendererProps } from "@tiptap/core";
import type { FileAttachmentAttrs } from "@nextnotes/shared";
import { fileIconFor, formatFileSize } from "./fileIcon";
import { icon as renderIcon } from "../../ui/icons";
import { safeAttachmentHref } from "./safeAttachmentHref";
import { t } from "../../i18n";

interface NodeViewReturn {
	dom: HTMLElement;
}

/** Read-only rendering for an anonymous public-share visitor - the same
 * chip as FileAttachmentView.ts, minus the delete button. `src` has
 * already been rewritten to PublicAssetController's token-scoped route
 * (see PublicShareTemplateProvider::rewriteAssetReferences()). */
export function createPublicFileAttachmentView(props: NodeViewRendererProps): NodeViewReturn {
	const attrs = props.node.attrs as FileAttachmentAttrs;

	const dom = document.createElement("div");
	dom.className = "nn-file-attachment";

	const icon = document.createElement("span");
	icon.className = "nn-file-attachment__icon";
	icon.replaceChildren(renderIcon(fileIconFor(attrs.filename)));
	dom.appendChild(icon);

	const link = document.createElement("a");
	link.className = "nn-file-attachment__link";
	link.href = safeAttachmentHref(attrs.src);
	link.download = attrs.filename;
	link.target = "_blank";
	link.rel = "noopener noreferrer";
	dom.appendChild(link);

	const name = document.createElement("span");
	name.className = "nn-file-attachment__name";
	name.textContent = attrs.filename || t("Untitled file");
	link.appendChild(name);

	const size = document.createElement("span");
	size.className = "nn-file-attachment__size";
	size.textContent = formatFileSize(attrs.size);
	dom.appendChild(size);

	return { dom };
}
