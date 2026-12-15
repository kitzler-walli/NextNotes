import { Node, mergeAttributes } from "@tiptap/core";

export const FILE_ATTACHMENT_NODE_NAME = "fileAttachment";

/**
 * A structural stand-in for DOM's HTMLElement, just the bit parseHTML
 * needs - see the identical interface in annotatedImageSchema.ts for why.
 */
interface AttributeElement {
	getAttribute(name: string): string | null;
}

/**
 * Pulled out as its own plain function for the same reason as
 * annotatedImageAttributeConfig() in annotatedImageSchema.ts - directly
 * unit-testable without booting a Tiptap/ProseMirror editor.
 */
export function fileAttachmentAttributeConfig() {
	return {
		src: {
			default: "",
			parseHTML: (element: AttributeElement) => element.getAttribute("data-src") ?? "",
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-src": attributes.src }),
		},
		filename: {
			default: "",
			parseHTML: (element: AttributeElement) => element.getAttribute("data-filename") ?? "",
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-filename": attributes.filename }),
		},
		size: {
			default: 0,
			parseHTML: (element: AttributeElement) => Number(element.getAttribute("data-size") ?? 0),
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-size": attributes.size }),
		},
	};
}

/**
 * Schema only - no NodeView here, same split as annotatedImageSchema.ts:
 * the interactive rendering (the chip, its download link, delete button)
 * is web-only DOM code in web/src/extensions/fileAttachment, which
 * extends this node via .extend({ addNodeView() {...} }).
 */
export function createFileAttachmentSchema() {
	return Node.create({
		name: FILE_ATTACHMENT_NODE_NAME,
		group: "block",
		atom: true,
		draggable: true,

		addAttributes: fileAttachmentAttributeConfig,

		parseHTML() {
			return [{ tag: `div[data-type="${FILE_ATTACHMENT_NODE_NAME}"]` }];
		},

		renderHTML({ HTMLAttributes }) {
			return ["div", mergeAttributes(HTMLAttributes, { "data-type": FILE_ATTACHMENT_NODE_NAME })];
		},
	});
}
