import type { AnnotationShape, ArrowHead, StrokeDash, TextShape } from "@nextnotes/shared";
import { DEFAULT_STYLE, fontFamilyCss, safeColor, safeNumber, safeOptionalColor, withOpacity } from "./annotationStyle";
import { sanitizeShapeText } from "./sanitizeShapeText";

export const SVG_NS = "http://www.w3.org/2000/svg";

/** An arbitrary "authoring" font-size, in CSS px, used only inside the
 * scale-transformed group a text shape renders into (see the "text" case
 * below) - never the shape's actual visual size. Chrome (confirmed via
 * hands-on testing) lays out text at a real CSS font-size BEFORE any
 * ambient SVG viewBox/transform scaling is applied, and collapses a font-
 * size as small as a shape's actual fontSize (a fraction like 0.045,
 * meant to be interpreted as viewBox units, not CSS px) to zero-height
 * glyphs - unlike a native SVG shape's stroke-width or a <text> element's
 * font-size attribute, both of which are plain user-space numbers scaled
 * by the transform matrix at paint time, not real CSS lengths laid out
 * beforehand. Authoring at a large, perfectly ordinary CSS size instead,
 * then shrinking the whole already-laid-out subtree down to the shape's
 * real size via `scale()`, sidesteps that collapse entirely. */
const TEXT_AUTHORING_FONT_SIZE_PX = 100;

/**
 * The annotation SVG's viewBox is `0 0 imageAspectRatio 1` rather than a
 * plain `0 0 1 1` stretched with preserveAspectRatio="none": since the
 * viewBox then has the image's own aspect ratio, the SVG scales uniformly
 * and a stroke is equally thick in every direction, a circle stays round,
 * and an arrowhead keeps its shape. Shapes are still STORED as 0-1
 * fractions of the image's width/height (see the shared schema's
 * docblock) - rendering just multiplies every x by the aspect ratio, and
 * every width-relative size (stroke width, font size) by it too, since in
 * this space 1 unit = the image's height.
 */
export function createAnnotationSvg(imageAspectRatio: number): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", `0 0 ${imageAspectRatio} 1`);
	svg.setAttribute("preserveAspectRatio", "none");
	return svg;
}

/** intrinsicWidth / intrinsicHeight, falling back to 1 for a missing or
 * zero size, which would otherwise produce an invalid viewBox. */
export function aspectRatioOf(intrinsicWidth: number, intrinsicHeight: number): number {
	return intrinsicWidth > 0 && intrinsicHeight > 0 ? intrinsicWidth / intrinsicHeight : 1;
}

/**
 * Builds the SVG element for one shape - a pure, side-effect-free
 * rendering function shared between the interactive AnnotationLayer
 * (editing) and PublicAnnotatedImageView (anonymous read-only rendering),
 * so the two can never visually drift apart from having separately
 * maintained rendering code. See createAnnotationSvg() for the
 * coordinate space it renders into.
 *
 * Every style value is read defensively (safeColor() etc.), since the
 * shape can come from a hand-crafted shapes.json - see
 * sanitizeShapeText.ts.
 */
export function renderShapeToSvg(shape: AnnotationShape, imageAspectRatio = 1): SVGElement {
	const ar = imageAspectRatio;
	const color = safeColor(shape.color, DEFAULT_STYLE.color);
	switch (shape.type) {
		case "freehand": {
			const strokeWidth = safeNumber(shape.width, DEFAULT_STYLE.strokeWidth, 0, 0.2) * ar;
			const d = pathFromPoints(shape.points, ar);
			const g = createGroup();
			g.appendChild(hitArea("path", { d }, strokeWidth));
			const el = document.createElementNS(SVG_NS, "path");
			el.setAttribute("d", d);
			el.setAttribute("fill", "none");
			applyStroke(el, color, strokeWidth, shape.dash);
			g.appendChild(el);
			return g;
		}
		case "line":
		case "arrow": {
			const strokeWidth = safeNumber(shape.width, DEFAULT_STYLE.strokeWidth, 0, 0.2) * ar;
			const start: Point = [shape.x1 * ar, shape.y1];
			const end: Point = [shape.x2 * ar, shape.y2];
			const startHead = shape.type === "arrow" ? (shape.startHead ?? "none") : "none";
			const endHead = shape.type === "arrow" ? (shape.endHead ?? "triangle") : "none";
			const headLength = Math.max(strokeWidth * 4.5, 0.02);

			const g = createGroup();
			g.appendChild(hitArea("line", { x1: start[0], y1: start[1], x2: end[0], y2: end[1] }, strokeWidth));
			// Pulled back from a solid head's tip so the line's own round
			// cap doesn't poke out past it.
			const lineStart = pullBack(start, end, headInset(startHead, headLength));
			const lineEnd = pullBack(end, start, headInset(endHead, headLength));
			const el = document.createElementNS(SVG_NS, "line");
			el.setAttribute("x1", String(lineStart[0]));
			el.setAttribute("y1", String(lineStart[1]));
			el.setAttribute("x2", String(lineEnd[0]));
			el.setAttribute("y2", String(lineEnd[1]));
			applyStroke(el, color, strokeWidth, shape.dash);
			g.appendChild(el);
			appendArrowHead(g, startHead, start, end, headLength, color, strokeWidth);
			appendArrowHead(g, endHead, end, start, headLength, color, strokeWidth);
			return g;
		}
		case "rect":
		case "ellipse":
		case "diamond": {
			const strokeWidth = safeNumber(shape.width, DEFAULT_STYLE.strokeWidth, 0, 0.2) * ar;
			const left = Math.min(shape.x1, shape.x2) * ar;
			const top = Math.min(shape.y1, shape.y2);
			const width = Math.abs(shape.x2 - shape.x1) * ar;
			const height = Math.abs(shape.y2 - shape.y1);
			let el: SVGElement;
			if (shape.type === "rect") {
				el = document.createElementNS(SVG_NS, "rect");
				el.setAttribute("x", String(left));
				el.setAttribute("y", String(top));
				el.setAttribute("width", String(width));
				el.setAttribute("height", String(height));
			} else if (shape.type === "ellipse") {
				el = document.createElementNS(SVG_NS, "ellipse");
				el.setAttribute("cx", String(left + width / 2));
				el.setAttribute("cy", String(top + height / 2));
				el.setAttribute("rx", String(width / 2));
				el.setAttribute("ry", String(height / 2));
			} else {
				el = document.createElementNS(SVG_NS, "polygon");
				const cx = left + width / 2;
				const cy = top + height / 2;
				el.setAttribute("points", `${cx},${top} ${left + width},${cy} ${cx},${top + height} ${left},${cy}`);
			}
			// A transparent, wider copy of the outline under the real one -
			// see hitArea(). Without it, an unfilled box on a large image
			// could only be selected by hitting its exact outline.
			const hit = el.cloneNode() as SVGElement;
			hit.setAttribute("fill", "none");
			hit.setAttribute("stroke", "transparent");
			hit.setAttribute("stroke-width", String(Math.max(strokeWidth, 0.03)));
			hit.setAttribute("class", "nn-annotation-hit-area");

			const fill = safeOptionalColor(shape.fill);
			el.setAttribute("fill", fill ?? "none");
			if (fill) {
				el.setAttribute("fill-opacity", String(safeNumber(shape.fillOpacity, 1, 0, 1)));
			}
			applyStroke(el, color, strokeWidth, shape.dash);
			el.setAttribute("class", "nn-annotation-shape__body");
			const g = createGroup();
			g.append(hit, el);
			return g;
		}
		case "text": {
			// A <foreignObject> (real HTML inside it) rather than SVG <text>,
			// so the content can carry inline formatting (bold/italic/
			// underline/strike) and wrap within a fixed-size box - SVG <text>
			// can do neither without manually laying out <tspan>s. Its
			// content is HTML from a real contenteditable box (see
			// startTextEdit() in AnnotatedImageView.ts) written via innerHTML
			// here, so it's re-sanitized on every render regardless of where
			// it came from - see sanitizeShapeText.ts's own docblock for why
			// that matters.
			//
			// Wrapped in a <g> that does the x/y placement AND a scale-down
			// transform, rather than putting x/y/width/height/font-size
			// directly on the foreignObject in raw viewBox units - see
			// TEXT_AUTHORING_FONT_SIZE_PX's own docblock for why a real CSS
			// font-size has to be authored at a normal size and shrunk via
			// transform, not set directly to a tiny fractional value.
			const fontSizeFraction = safeNumber(shape.fontSize, DEFAULT_STYLE.fontSize, 0.002, 0.5);
			const scale = (fontSizeFraction * ar) / TEXT_AUTHORING_FONT_SIZE_PX;
			const g = document.createElementNS(SVG_NS, "g");
			g.setAttribute("transform", `translate(${shape.x * ar} ${shape.y}) scale(${scale})`);
			g.setAttribute("class", "nn-annotation-shape");

			const el = document.createElementNS(SVG_NS, "foreignObject");
			el.setAttribute("x", "0");
			el.setAttribute("y", "0");
			el.setAttribute("width", String((shape.width * ar) / scale));
			el.setAttribute("height", String(shape.height / scale));

			const div = document.createElement("div");
			div.className = "nn-annotation-shape__text";
			applyTextBoxStyle(div, shape, TEXT_AUTHORING_FONT_SIZE_PX, TEXT_AUTHORING_FONT_SIZE_PX / fontSizeFraction);
			div.innerHTML = sanitizeShapeText(shape.content);
			el.appendChild(div);
			g.appendChild(el);
			return g;
		}
	}
}

/**
 * Applies a text shape's box styling (font, color, alignment, background,
 * border) to an HTML element. Shared by the SVG rendering above and the
 * inline editor (see startTextEdit() in AnnotatedImageView.ts), so a label
 * looks the same while it's being typed as after it's committed.
 * `fontSizePx` is the real CSS font size to use, and `pxPerWidthUnit` how
 * many CSS px one unit of "fraction of the image's width" is in that
 * element's own space, for converting the border width.
 */
export function applyTextBoxStyle(
	el: HTMLElement,
	style: Pick<TextShape, "color" | "fontFamily" | "textAlign" | "background" | "backgroundOpacity" | "borderColor" | "borderWidth">,
	fontSizePx: number,
	pxPerWidthUnit: number,
): void {
	el.style.color = safeColor(style.color, DEFAULT_STYLE.color);
	el.style.fontSize = `${fontSizePx}px`;
	el.style.fontFamily = fontFamilyCss(style.fontFamily);
	el.style.textAlign = style.textAlign === "center" || style.textAlign === "right" ? style.textAlign : "left";
	const background = safeOptionalColor(style.background);
	el.style.background = background ? withOpacity(background, safeNumber(style.backgroundOpacity, 1, 0, 1)) : "transparent";
	const borderColor = safeOptionalColor(style.borderColor);
	const borderWidth = safeNumber(style.borderWidth, 0, 0, 0.1);
	el.style.border = borderColor && borderWidth > 0 ? `${borderWidth * pxPerWidthUnit}px solid ${borderColor}` : "none";
}

type Point = [number, number];

function createGroup(): SVGGElement {
	const g = document.createElementNS(SVG_NS, "g") as SVGGElement;
	g.setAttribute("class", "nn-annotation-shape");
	return g;
}

/** An invisible, wider copy of a thin stroke, so a hairline is still easy
 * to click and select - without it, selecting a thin line meant hitting
 * its exact 1-2 px. */
function hitArea(tag: "path" | "line", attributes: Record<string, string | number>, strokeWidth: number): SVGElement {
	const el = document.createElementNS(SVG_NS, tag);
	for (const [name, value] of Object.entries(attributes)) {
		el.setAttribute(name, String(value));
	}
	el.setAttribute("fill", "none");
	el.setAttribute("stroke", "transparent");
	el.setAttribute("stroke-width", String(Math.max(strokeWidth, 0.03)));
	el.setAttribute("stroke-linecap", "round");
	el.setAttribute("class", "nn-annotation-hit-area");
	return el;
}

function applyStroke(el: SVGElement, color: string, strokeWidth: number, dash: StrokeDash | undefined): void {
	el.setAttribute("stroke", color);
	el.setAttribute("stroke-width", String(strokeWidth));
	el.setAttribute("stroke-linecap", "round");
	el.setAttribute("stroke-linejoin", "round");
	if (dash === "dashed") {
		el.setAttribute("stroke-dasharray", `${strokeWidth * 3} ${strokeWidth * 2.5}`);
	} else if (dash === "dotted") {
		// A zero-length dash plus a round cap draws a dot.
		el.setAttribute("stroke-dasharray", `0 ${strokeWidth * 2}`);
	}
}

/** How far the line itself stops short of a head's tip. */
function headInset(head: ArrowHead, headLength: number): number {
	switch (head) {
		case "triangle":
			return headLength * 0.8;
		case "diamond":
			return headLength;
		default:
			return 0;
	}
}

/** `from`, moved `distance` towards `towards` (never past it). */
function pullBack(from: Point, towards: Point, distance: number): Point {
	const dx = towards[0] - from[0];
	const dy = towards[1] - from[1];
	const length = Math.hypot(dx, dy);
	if (length === 0 || distance === 0) {
		return from;
	}
	const t = Math.min(distance / length, 1);
	return [from[0] + dx * t, from[1] + dy * t];
}

/** Draws `head` with its tip at `tip`, pointing away from `from`. Real
 * geometry rather than an SVG <marker>: a marker's `fill="context-stroke"`
 * (needed for it to follow each shape's own color) isn't supported in
 * every browser. */
function appendArrowHead(g: SVGGElement, head: ArrowHead, tip: Point, from: Point, headLength: number, color: string, strokeWidth: number): void {
	if (head === "none") {
		return;
	}
	const length = Math.hypot(tip[0] - from[0], tip[1] - from[1]);
	if (length === 0) {
		return;
	}
	// Unit vector along the line (pointing at the tip), and its normal.
	const ux = (tip[0] - from[0]) / length;
	const uy = (tip[1] - from[1]) / length;
	const nx = -uy;
	const ny = ux;
	const along = (distance: number, sideways: number): string => `${tip[0] - ux * distance + nx * sideways},${tip[1] - uy * distance + ny * sideways}`;

	let el: SVGElement;
	switch (head) {
		case "triangle":
			el = document.createElementNS(SVG_NS, "polygon");
			el.setAttribute("points", `${tip[0]},${tip[1]} ${along(headLength, headLength * 0.5)} ${along(headLength, -headLength * 0.5)}`);
			el.setAttribute("fill", color);
			el.setAttribute("stroke", color);
			el.setAttribute("stroke-width", String(strokeWidth * 0.5));
			el.setAttribute("stroke-linejoin", "round");
			break;
		case "open":
			el = document.createElementNS(SVG_NS, "polyline");
			el.setAttribute("points", `${along(headLength, headLength * 0.55)} ${tip[0]},${tip[1]} ${along(headLength, -headLength * 0.55)}`);
			el.setAttribute("fill", "none");
			el.setAttribute("stroke", color);
			el.setAttribute("stroke-width", String(strokeWidth));
			el.setAttribute("stroke-linecap", "round");
			el.setAttribute("stroke-linejoin", "round");
			break;
		case "diamond":
			el = document.createElementNS(SVG_NS, "polygon");
			el.setAttribute(
				"points",
				`${tip[0]},${tip[1]} ${along(headLength / 2, headLength * 0.32)} ${along(headLength, 0)} ${along(headLength / 2, -headLength * 0.32)}`,
			);
			el.setAttribute("fill", color);
			el.setAttribute("stroke", color);
			el.setAttribute("stroke-width", String(strokeWidth * 0.5));
			el.setAttribute("stroke-linejoin", "round");
			break;
		case "circle": {
			el = document.createElementNS(SVG_NS, "circle");
			el.setAttribute("cx", String(tip[0]));
			el.setAttribute("cy", String(tip[1]));
			el.setAttribute("r", String(headLength * 0.32));
			el.setAttribute("fill", color);
			break;
		}
		case "bar":
			el = document.createElementNS(SVG_NS, "line");
			el.setAttribute("x1", String(tip[0] + nx * headLength * 0.5));
			el.setAttribute("y1", String(tip[1] + ny * headLength * 0.5));
			el.setAttribute("x2", String(tip[0] - nx * headLength * 0.5));
			el.setAttribute("y2", String(tip[1] - ny * headLength * 0.5));
			el.setAttribute("stroke", color);
			el.setAttribute("stroke-width", String(strokeWidth));
			el.setAttribute("stroke-linecap", "round");
			break;
	}
	g.appendChild(el);
}

function pathFromPoints(points: [number, number, number][], ar: number): string {
	if (points.length === 0) {
		return "";
	}
	const [firstX, firstY] = points[0];
	let d = `M ${firstX * ar} ${firstY}`;
	for (const [x, y] of points.slice(1)) {
		d += ` L ${x * ar} ${y}`;
	}
	return d;
}

export function boundingBoxOf(shape: AnnotationShape): [number, number, number, number] {
	switch (shape.type) {
		case "freehand": {
			const xs = shape.points.map((p) => p[0]);
			const ys = shape.points.map((p) => p[1]);
			return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
		}
		case "line":
		case "arrow":
		case "rect":
		case "ellipse":
		case "diamond":
			return [Math.min(shape.x1, shape.x2), Math.min(shape.y1, shape.y2), Math.max(shape.x1, shape.x2), Math.max(shape.y1, shape.y2)];
		case "text":
			// Unlike every other shape, a text box's size is stored
			// directly (see TextShape.width/height's own docblock) rather
			// than derived from its points - it's measured once, from the
			// real rendered box, when the edit that created/resized it
			// commits (see startTextEdit() in AnnotatedImageView.ts).
			return [shape.x, shape.y, shape.x + shape.width, shape.y + shape.height];
	}
}
