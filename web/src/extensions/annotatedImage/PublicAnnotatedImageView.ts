import type { NodeViewRendererProps } from "@tiptap/core";
import type { AnnotatedImageAttrs, AnnotationShape } from "@nextnotes/shared";
import { aspectRatioOf, createAnnotationSvg, renderShapeToSvg } from "./renderShape";

interface NodeViewReturn {
	dom: HTMLElement;
}

/**
 * A read-only rendering for an anonymous public-share visitor: the image
 * and its shape annotations, but none of the interactive machinery
 * (AnnotatedImageView.ts's tool toolbar, click-to-edit) since there's
 * nothing for an anonymous visitor to edit. `shapes` arrives
 * pre-resolved from the server (see PublicShareTemplateProvider's
 * rewriteAssetReferences()) rather than being fetched client-side, since
 * there's no authenticated session here to fetch it with anyway. Reuses
 * renderShapeToSvg() from the interactive layer so the two can never
 * visually drift apart.
 */
export function createPublicAnnotatedImageView(props: NodeViewRendererProps): NodeViewReturn {
	const attrs = props.node.attrs as AnnotatedImageAttrs & { shapes: AnnotationShape[] };

	const dom = document.createElement("div");
	dom.className = "nn-annotated-image";
	dom.style.width = `${attrs.displayWidth ?? (attrs.intrinsicWidth || 300)}px`;

	const wrapper = document.createElement("div");
	wrapper.className = "nn-annotated-image__wrapper";
	wrapper.style.aspectRatio = `${attrs.intrinsicWidth} / ${attrs.intrinsicHeight}`;
	dom.appendChild(wrapper);

	const img = document.createElement("img");
	img.className = "nn-annotated-image__img";
	img.src = attrs.src;
	wrapper.appendChild(img);

	if (attrs.shapes.length > 0) {
		renderShapes(wrapper, attrs.shapes, aspectRatioOf(attrs.intrinsicWidth, attrs.intrinsicHeight));
	}

	return { dom };
}

function renderShapes(container: HTMLElement, shapes: AnnotationShape[], imageAspectRatio: number): void {
	const svg = createAnnotationSvg(imageAspectRatio);
	svg.classList.add("nn-annotation-layer", "nn-annotation-layer--static");
	for (const shape of shapes) {
		svg.appendChild(renderShapeToSvg(shape, imageAspectRatio));
	}
	container.appendChild(svg);
}
