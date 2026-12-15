import { Node, mergeAttributes } from "@tiptap/core";

export const ANNOTATED_IMAGE_NODE_NAME = "annotatedImage";

/**
 * A structural stand-in for DOM's HTMLElement, just the bit parseHTML
 * needs - kept minimal deliberately so this file has no dependency on the
 * "DOM" lib and stays importable from a non-browser context (e.g. a future
 * Node-based sync-server).
 */
interface AttributeElement {
	getAttribute(name: string): string | null;
}

/**
 * Pulled out of addAttributes() below as its own plain function - it has
 * no dependency on Tiptap's extension `this` context (no `this.parent()`,
 * `this.options`, etc.), so this lets the parseHTML/renderHTML round-trip
 * for each attribute be unit tested directly (see
 * annotatedImageSchema.test.ts) without booting a real Tiptap/ProseMirror
 * editor just to reach them.
 */
export function annotatedImageAttributeConfig() {
	return {
		src: {
			default: "",
			parseHTML: (element: AttributeElement) => element.getAttribute("data-src") ?? "",
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-src": attributes.src }),
		},
		intrinsicWidth: {
			default: 0,
			parseHTML: (element: AttributeElement) => Number(element.getAttribute("data-intrinsic-width") ?? 0),
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-intrinsic-width": attributes.intrinsicWidth }),
		},
		intrinsicHeight: {
			default: 0,
			parseHTML: (element: AttributeElement) => Number(element.getAttribute("data-intrinsic-height") ?? 0),
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-intrinsic-height": attributes.intrinsicHeight }),
		},
		shapesRef: {
			default: null as string | null,
			parseHTML: (element: AttributeElement) => element.getAttribute("data-shapes-ref") || null,
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-shapes-ref": attributes.shapesRef ?? "" }),
		},
		displayWidth: {
			default: null as number | null,
			parseHTML: (element: AttributeElement) => {
				const raw = element.getAttribute("data-display-width");
				return raw ? Number(raw) : null;
			},
			renderHTML: (attributes: Record<string, unknown>) => ({ "data-display-width": attributes.displayWidth ?? "" }),
		},
	};
}

/**
 * Schema only - no NodeView here. The interactive rendering (image + shape
 * annotation layer, pointer capture) is web-only DOM/SVG
 * code that lives in web/src/extensions/annotatedImage, which extends
 * this node via .extend({ addNodeView() {...} }). This file is
 * renderer-agnostic so a future sync-server (build-order phase 5-6) can
 * import the same schema for content.json <-> Y.Doc conversion without
 * pulling in any DOM code.
 *
 * Every shape coordinate (see ShapesDocument/AnnotationShape) is always
 * 0.0-1.0 fractions of intrinsicWidth/intrinsicHeight - never absolute
 * pixels - so placement stays correct at any display size.
 */
export function createAnnotatedImageSchema() {
	return Node.create({
		name: ANNOTATED_IMAGE_NODE_NAME,
		group: "block",
		atom: true,
		draggable: true,

		addAttributes: annotatedImageAttributeConfig,

		parseHTML() {
			return [{ tag: `div[data-type="${ANNOTATED_IMAGE_NODE_NAME}"]` }];
		},

		renderHTML({ HTMLAttributes }) {
			return [
				"div",
				mergeAttributes(HTMLAttributes, { "data-type": ANNOTATED_IMAGE_NODE_NAME }),
				["img", { src: HTMLAttributes["data-src"] as string }],
			];
		},
	});
}
