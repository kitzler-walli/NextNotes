import type { Editor, NodeViewRendererProps } from "@tiptap/core";
import { isPendingSrc } from "../../offline/pendingAssets";
import type { FileAttachmentAttrs } from "@nextnotes/shared";
import { fileIconFor, formatFileSize } from "./fileIcon";
import { icon as renderIcon } from "../../ui/icons";
import { safeAttachmentHref } from "./safeAttachmentHref";
import { selectTextNear } from "../selectTextNear";
import { canPreviewAttachment, previewAttachment } from "./attachmentPreview";
import { isNativeHost, postToHost } from "../../host";
import { t } from "../../i18n";

interface NodeViewReturn {
	dom: HTMLElement;
	update: (updatedNode: NodeViewRendererProps["node"]) => boolean;
	stopEvent: (event: Event) => boolean;
}

/**
 * Renders a file attachment as a small chip: icon + filename + size, plus
 * download and delete buttons. Clicking the name opens the file in
 * Nextcloud's Viewer when it can show it (PDF, images, video, audio - see
 * attachmentPreview.ts) and downloads it otherwise. Same
 * stopEvent()-suppresses-NodeSelection reasoning as AnnotatedImageView.ts
 * - a plain click on this atom node would otherwise silently select the
 * whole node (no visible indicator) and the next keystroke typed
 * anywhere in the note would delete it.
 */
export function createFileAttachmentView(props: NodeViewRendererProps): NodeViewReturn {
	const { node, editor, getPos } = props;

	let currentAttrs = node.attrs as FileAttachmentAttrs;

	const dom = document.createElement("div");
	dom.className = "nn-file-attachment";

	const icon = document.createElement("span");
	icon.className = "nn-file-attachment__icon";
	dom.appendChild(icon);

	const link = document.createElement("a");
	link.className = "nn-file-attachment__link";
	link.target = "_blank";
	link.rel = "noopener noreferrer";
	dom.appendChild(link);

	const name = document.createElement("span");
	name.className = "nn-file-attachment__name";
	link.appendChild(name);

	link.addEventListener("click", (event) => {
		// Modified clicks (new tab, save as...) keep the browser's own
		// handling of the download link.
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
			return;
		}
		if (openNatively(event, link)) {
			return;
		}
		if (link.href && canPreviewAttachment(currentAttrs.filename)) {
			event.preventDefault();
			previewAttachment(link.href, currentAttrs.filename);
		}
	});

	const size = document.createElement("span");
	size.className = "nn-file-attachment__size";
	dom.appendChild(size);

	const downloadButton = document.createElement("a");
	downloadButton.className = "nn-file-attachment__download";
	downloadButton.rel = "noopener noreferrer";
	downloadButton.appendChild(renderIcon("download", 18));
	downloadButton.title = t("Download");
	downloadButton.setAttribute("aria-label", t("Download this attachment"));
	downloadButton.addEventListener("click", (event) => openNatively(event, downloadButton));
	dom.appendChild(downloadButton);

	/** In the native apps the app shows the file (QuickLook on iPhone/iPad,
	 * its default app on the Mac, both with a way to save it) - following
	 * the link would load the file into the app's web view in place of the
	 * app itself. */
	function openNatively(event: MouseEvent, anchor: HTMLAnchorElement): boolean {
		if (!isNativeHost() || !anchor.href) {
			return false;
		}
		event.preventDefault();
		postToHost({ type: "openAttachment", url: anchor.href, filename: currentAttrs.filename });
		return true;
	}

	const deleteButton = document.createElement("button");
	deleteButton.type = "button";
	deleteButton.className = "nn-file-attachment__delete";
	deleteButton.appendChild(renderIcon("delete", 18));
	deleteButton.title = t("Remove attachment");
	deleteButton.setAttribute("aria-label", t("Remove this attachment"));
	deleteButton.addEventListener("click", () => {
		const pos = getPos();
		if (typeof pos !== "number") {
			return;
		}
		const chain = (editor as Editor).chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize });
		// Without an explicit target, ProseMirror's own post-delete
		// selection mapping can resolve onto a neighboring atom node
		// (NodeSelection) or into a non-textblock position that silently
		// swallows keystrokes (both observed with two attachments/images
		// placed back-to-back) - see selectTextNear()'s own docblock.
		selectTextNear(chain, pos, -1).run();
	});
	dom.appendChild(deleteButton);

	function render(): void {
		icon.replaceChildren(renderIcon(fileIconFor(currentAttrs.filename)));
		if (isPendingSrc(currentAttrs.src)) {
			// Added offline - downloadable once it has been uploaded.
			link.removeAttribute("href");
			link.title = t("Waiting to upload");
			downloadButton.removeAttribute("href");
			downloadButton.hidden = true;
		} else {
			link.href = safeAttachmentHref(currentAttrs.src);
			link.title = canPreviewAttachment(currentAttrs.filename) ? t("Open") : t("Download");
			downloadButton.href = link.href;
			downloadButton.hidden = false;
		}
		// download (not just href) is what makes a same-origin link save
		// the file under its real name instead of navigating to it - the
		// server's own Content-Disposition uses the random assetId-based
		// storage filename, not the user's original one (see
		// AssetController::show()).
		link.download = currentAttrs.filename;
		downloadButton.download = currentAttrs.filename;
		name.textContent = currentAttrs.filename || t("Untitled file");
		size.textContent = formatFileSize(currentAttrs.size);
	}

	render();

	return {
		dom,
		update(updatedNode) {
			if (updatedNode.type.name !== node.type.name) {
				return false;
			}
			currentAttrs = updatedNode.attrs as FileAttachmentAttrs;
			render();
			return true;
		},
		stopEvent(event) {
			return event.type === "mousedown" || event.type === "pointerdown";
		},
	};
}
