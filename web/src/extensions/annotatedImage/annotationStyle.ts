import type { AnnotationShape, ArrowHead, StrokeDash, TextAlign, TextFontFamily } from "@nextnotes/shared";
import { t } from "../../i18n";

/**
 * The style panel's current values (see StyleBar.ts). One flat object
 * shared by every tool, like most drawing apps: picking red for an arrow
 * also makes the next rectangle red. It's copied into each new shape when
 * that shape is created, and editing it while a shape is selected
 * rewrites that shape too (see applyStyleToShape()).
 *
 * Every size (strokeWidth, fontSize, borderWidth) is a fraction of the
 * image's LONGER side, so a preset looks equally thick on a landscape and
 * a tall portrait image - shapes themselves store sizes as fractions of
 * the image's width (see the shared schema), converted via
 * scaleStyleSizes() with sizeScaleFor() the image's aspect ratio. As a
 * fraction of width alone, "Medium" on a 200px-wide portrait image came
 * out as a barely visible, hard-to-click 1px hairline (confirmed via
 * hands-on testing).
 */
export interface AnnotationStyle {
	/** Stroke color for drawn shapes, text color for text. */
	color: string;
	strokeWidth: number;
	dash: StrokeDash;
	/** Box (rect/ellipse/diamond) interior. */
	fill: string | null;
	fillOpacity: number;
	startHead: ArrowHead;
	endHead: ArrowHead;
	fontFamily: TextFontFamily;
	fontSize: number;
	textAlign: TextAlign;
	/** Text box background, kept separate from `fill` so a filled rectangle
	 * doesn't give the next text label a background too. */
	textBackground: string | null;
	textBackgroundOpacity: number;
	borderColor: string | null;
	borderWidth: number;
}

export const DEFAULT_STYLE: AnnotationStyle = {
	color: "#e53935",
	strokeWidth: 0.006,
	dash: "solid",
	fill: null,
	fillOpacity: 1,
	startHead: "none",
	endHead: "triangle",
	fontFamily: "sans",
	fontSize: 0.045,
	textAlign: "left",
	textBackground: null,
	textBackgroundOpacity: 1,
	borderColor: null,
	borderWidth: 0,
};

export const COLOR_PALETTE: { value: string; label: string }[] = [
	{ value: "#e53935", label: t("Red") },
	{ value: "#fb8c00", label: t("Orange") },
	{ value: "#fdd835", label: t("Yellow") },
	{ value: "#43a047", label: t("Green") },
	{ value: "#00acc1", label: t("Cyan") },
	{ value: "#1e88e5", label: t("Blue") },
	{ value: "#8e24aa", label: t("Purple") },
	{ value: "#d81b60", label: t("Pink") },
	{ value: "#000000", label: t("Black") },
	{ value: "#757575", label: t("Gray") },
	{ value: "#ffffff", label: t("White") },
];

export const STROKE_WIDTHS: { value: number; label: string }[] = [
	{ value: 0.003, label: t("Thin") },
	{ value: 0.006, label: t("Medium") },
	{ value: 0.01, label: t("Thick") },
	{ value: 0.016, label: t("Extra thick") },
];

export const BORDER_WIDTHS: { value: number; label: string }[] = [
	{ value: 0, label: t("No border") },
	{ value: 0.002, label: t("Thin") },
	{ value: 0.004, label: t("Medium") },
	{ value: 0.008, label: t("Thick") },
];

export const DASHES: { value: StrokeDash; label: string }[] = [
	{ value: "solid", label: t("Solid") },
	{ value: "dashed", label: t("Dashed") },
	{ value: "dotted", label: t("Dotted") },
];

export const ARROW_HEADS: { value: ArrowHead; label: string }[] = [
	{ value: "none", label: t("None") },
	{ value: "triangle", label: t("Triangle") },
	{ value: "open", label: t("Open##arrowhead") },
	{ value: "diamond", label: t("Diamond") },
	{ value: "circle", label: t("Circle") },
	{ value: "bar", label: t("Bar") },
];

export const FONT_SIZES: { value: number; label: string }[] = [
	{ value: 0.015, label: t("Tiny") },
	{ value: 0.022, label: t("Small") },
	{ value: 0.032, label: t("Normal") },
	{ value: 0.045, label: t("Large") },
	{ value: 0.065, label: t("Huge") },
	{ value: 0.09, label: t("Giant") },
];

export const FONT_FAMILIES: { value: TextFontFamily; label: string; css: string }[] = [
	{ value: "sans", label: t("Sans-serif"), css: 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif' },
	{ value: "serif", label: t("Serif"), css: 'Georgia, "Times New Roman", serif' },
	{ value: "mono", label: t("Monospace"), css: 'ui-monospace, Menlo, Consolas, "Courier New", monospace' },
	{ value: "hand", label: t("Handwritten"), css: '"Comic Sans MS", "Chalkboard SE", "Comic Neue", "Segoe Print", cursive' },
];

export const TEXT_ALIGNS: { value: TextAlign; label: string }[] = [
	{ value: "left", label: t("Align left") },
	{ value: "center", label: t("Center") },
	{ value: "right", label: t("Align right") },
];

export const OPACITIES: { value: number; label: string }[] = [
	{ value: 1, label: "100%" },
	{ value: 0.75, label: "75%" },
	{ value: 0.5, label: "50%" },
	{ value: 0.25, label: "25%" },
];

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Colors come from shapes.json, which any collaborator can hand-craft
 * (see sanitizeShapeText.ts), and end up in SVG attributes and inline
 * styles - only a plain hex color is let through. */
export function safeColor(value: unknown, fallback: string): string {
	return typeof value === "string" && HEX_COLOR.test(value) ? value : fallback;
}

/** Like safeColor(), but null (meaning "none") stays null. */
export function safeOptionalColor(value: unknown): string | null {
	return typeof value === "string" && HEX_COLOR.test(value) ? value : null;
}

export function safeNumber(value: unknown, fallback: number, min: number, max: number): number {
	return typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export function fontFamilyCss(family: unknown): string {
	return (FONT_FAMILIES.find((entry) => entry.value === family) ?? FONT_FAMILIES[0]).css;
}

/** "#rrggbb" (or "#rgb") plus an opacity, as a CSS rgba() color. */
export function withOpacity(hex: string, opacity: number): string {
	let digits = hex.slice(1);
	if (digits.length === 3) {
		digits = digits
			.split("")
			.map((digit) => digit + digit)
			.join("");
	}
	const r = parseInt(digits.slice(0, 2), 16);
	const g = parseInt(digits.slice(2, 4), 16);
	const b = parseInt(digits.slice(4, 6), 16);
	return `rgba(${r}, ${g}, ${b}, ${opacity})`;
}

/** The style panel values a shape currently has - what the panel shows
 * while that shape is selected. Only the fields that apply to the shape's
 * type are returned; the rest keep the panel's own current values. */
export function styleFromShape(shape: AnnotationShape): Partial<AnnotationStyle> {
	switch (shape.type) {
		case "freehand":
		case "line":
			return { color: shape.color, strokeWidth: shape.width, dash: shape.dash ?? "solid" };
		case "arrow":
			return {
				color: shape.color,
				strokeWidth: shape.width,
				dash: shape.dash ?? "solid",
				startHead: shape.startHead ?? "none",
				endHead: shape.endHead ?? "triangle",
			};
		case "rect":
		case "ellipse":
		case "diamond":
			return {
				color: shape.color,
				strokeWidth: shape.width,
				dash: shape.dash ?? "solid",
				fill: shape.fill ?? null,
				fillOpacity: shape.fillOpacity ?? 1,
			};
		case "text":
			return {
				color: shape.color,
				fontFamily: shape.fontFamily ?? "sans",
				fontSize: shape.fontSize,
				textAlign: shape.textAlign ?? "left",
				textBackground: shape.background ?? null,
				textBackgroundOpacity: shape.backgroundOpacity ?? 1,
				borderColor: shape.borderColor ?? null,
				borderWidth: shape.borderWidth ?? 0,
			};
	}
}

/** Copies whichever of `style`'s fields apply to this shape's type onto
 * it - used both to stamp the full current style onto a newly drawn shape
 * and to apply a single changed panel value to a selected one. */
export function applyStyleToShape(shape: AnnotationShape, style: Partial<AnnotationStyle>): AnnotationShape {
	const stroke = {
		...(style.color !== undefined && { color: style.color }),
		...(style.strokeWidth !== undefined && { width: style.strokeWidth }),
		...(style.dash !== undefined && { dash: style.dash }),
	};
	switch (shape.type) {
		case "freehand":
		case "line":
			return { ...shape, ...stroke };
		case "arrow":
			return {
				...shape,
				...stroke,
				...(style.startHead !== undefined && { startHead: style.startHead }),
				...(style.endHead !== undefined && { endHead: style.endHead }),
			};
		case "rect":
		case "ellipse":
		case "diamond":
			return {
				...shape,
				...stroke,
				...(style.fill !== undefined && { fill: style.fill }),
				...(style.fillOpacity !== undefined && { fillOpacity: style.fillOpacity }),
			};
		case "text": {
			// A smaller/larger font resizes the box with it, so shrinking the
			// text doesn't leave it swimming in a mostly empty box (and
			// growing it doesn't clip it). A box that would then run past the
			// image's right/bottom edge is moved inward rather than squashed -
			// confirmed via hands-on testing that clamping its size instead
			// left a giant font in a sliver of a box, with the text cut off.
			let { x, y, width, height } = shape;
			if (style.fontSize !== undefined && shape.fontSize > 0 && style.fontSize !== shape.fontSize) {
				const ratio = style.fontSize / shape.fontSize;
				width = Math.min(width * ratio, 1);
				height = Math.min(height * ratio, 1);
				x = Math.max(0, Math.min(x, 1 - width));
				y = Math.max(0, Math.min(y, 1 - height));
			}
			return {
				...shape,
				x,
				y,
				width,
				height,
				...(style.color !== undefined && { color: style.color }),
				...(style.fontFamily !== undefined && { fontFamily: style.fontFamily }),
				...(style.fontSize !== undefined && { fontSize: style.fontSize }),
				...(style.textAlign !== undefined && { textAlign: style.textAlign }),
				...(style.textBackground !== undefined && { background: style.textBackground }),
				...(style.textBackgroundOpacity !== undefined && { backgroundOpacity: style.textBackgroundOpacity }),
				...(style.borderColor !== undefined && { borderColor: style.borderColor }),
				...(style.borderWidth !== undefined && { borderWidth: style.borderWidth }),
			};
		}
	}
}

/** Converts style sizes (fractions of the image's longer side) into shape
 * sizes (fractions of its width) for an image with this aspect ratio
 * (width / height) - 1 for any landscape or square image. */
export function sizeScaleFor(imageAspectRatio: number): number {
	return Math.max(1, 1 / imageAspectRatio);
}

/** Multiplies every size field present in `style` by `factor` - see
 * sizeScaleFor(). */
export function scaleStyleSizes<T extends Partial<AnnotationStyle>>(style: T, factor: number): T {
	return {
		...style,
		...(style.strokeWidth !== undefined && { strokeWidth: style.strokeWidth * factor }),
		...(style.fontSize !== undefined && { fontSize: style.fontSize * factor }),
		...(style.borderWidth !== undefined && { borderWidth: style.borderWidth * factor }),
	};
}

let currentStyleValue: AnnotationStyle | null = null;

/** The one style shared by every annotated image on the page - picking a
 * color on one image carries over to the next, rather than each image
 * keeping whatever it loaded when it was first rendered. */
export function currentStyle(): AnnotationStyle {
	currentStyleValue ??= loadRememberedStyle();
	return currentStyleValue;
}

export function updateCurrentStyle(patch: Partial<AnnotationStyle>): AnnotationStyle {
	currentStyleValue = { ...currentStyle(), ...patch };
	rememberStyle(currentStyleValue);
	return currentStyleValue;
}

const STORAGE_KEY = "nextnotes.annotationStyle";

/** The last-used style is remembered per browser as a convenience, so
 * picking blue once doesn't have to be repeated for every image. Storage
 * can be unavailable (private mode, blocked site data), in which case
 * this just falls back to the defaults. */
function loadRememberedStyle(): AnnotationStyle {
	try {
		const raw = window.localStorage.getItem(STORAGE_KEY);
		if (!raw) {
			return { ...DEFAULT_STYLE };
		}
		const parsed = JSON.parse(raw) as Partial<AnnotationStyle>;
		return {
			...DEFAULT_STYLE,
			...parsed,
			color: safeColor(parsed.color, DEFAULT_STYLE.color),
			fill: safeOptionalColor(parsed.fill),
			textBackground: safeOptionalColor(parsed.textBackground),
			borderColor: safeOptionalColor(parsed.borderColor),
		};
	} catch {
		return { ...DEFAULT_STYLE };
	}
}

function rememberStyle(style: AnnotationStyle): void {
	try {
		window.localStorage.setItem(STORAGE_KEY, JSON.stringify(style));
	} catch {
		// Not remembered - see loadRememberedStyle().
	}
}
