import type { ArrowHead, StrokeDash, TextAlign } from "@nextnotes/shared";
import {
	ARROW_HEADS,
	BORDER_WIDTHS,
	COLOR_PALETTE,
	DASHES,
	FONT_FAMILIES,
	FONT_SIZES,
	OPACITIES,
	STROKE_WIDTHS,
	TEXT_ALIGNS,
	type AnnotationStyle,
} from "./annotationStyle";
import { SVG_NS, renderShapeToSvg } from "./renderShape";
import { t, currentLanguage } from "../../i18n";

/** Which set of controls the style bar shows - picked from the selected
 * shape's type, or else the active drawing tool (see
 * AnnotatedImageView.ts's refreshStyleBar()). */
export type StyleContext = "freehand" | "line" | "arrow" | "box" | "text";

type ColorKey = "color" | "fill" | "textBackground" | "borderColor";
type OpacityKey = "fillOpacity" | "textBackgroundOpacity";

/**
 * The second toolbar row under an annotated image's tool buttons: color,
 * stroke width, dash, fill, arrowheads, and text box font/size/alignment/
 * background/border, whichever apply to the current context. Each control
 * is a small button showing its current value that opens a popover of
 * choices.
 *
 * Every mousedown inside it is preventDefault()-ed (except on the native
 * custom-color input, which needs it to open), so using the bar while a
 * text label's inline editor is open doesn't blur that editor and commit
 * it - the same trick the editor's own Bold/Italic buttons use.
 */
export class StyleBar {
	readonly el: HTMLDivElement;
	private closeOpenPopover: (() => void) | null = null;

	constructor(private readonly onChange: (patch: Partial<AnnotationStyle>) => void) {
		this.el = document.createElement("div");
		this.el.className = "nn-annotation-style-bar";
		this.el.addEventListener("mousedown", (event) => {
			if (!(event.target instanceof HTMLInputElement)) {
				event.preventDefault();
			}
		});
	}

	/** `imageWidthPx` is the on-screen length of the image's longer side,
	 * used to show font sizes (fractions of it - see AnnotationStyle) in
	 * real px. */
	render(context: StyleContext | null, style: AnnotationStyle, imageWidthPx: number): void {
		this.closeOpenPopover?.();
		this.el.replaceChildren();
		this.el.hidden = context === null;
		if (context === null) {
			return;
		}

		if (context === "text") {
			this.addColor("color", null, t("Text color"), "A", style, false);
			this.addChoice(
				t("Font"),
				FONT_FAMILIES,
				style.fontFamily,
				(value) => this.onChange({ fontFamily: value }),
				(option) => fontIcon(option.css),
			);
			this.addChoice(
				t("Font size"),
				FONT_SIZES.map((option) => ({ ...option, label: `${option.label} · ${Math.round(option.value * imageWidthPx)}px` })),
				style.fontSize,
				(value) => this.onChange({ fontSize: value }),
				(option) => textIcon(`${Math.round(option.value * imageWidthPx)}`),
			);
			this.addChoice(
				t("Alignment"),
				TEXT_ALIGNS,
				style.textAlign,
				(value) => this.onChange({ textAlign: value }),
				(option) => alignIcon(option.value),
			);
			this.addDivider();
			this.addColor("textBackground", "textBackgroundOpacity", t("Background"), "▦", style, true);
			this.addColor("borderColor", null, t("Border color"), "▢", style, true);
			this.addChoice(
				t("Border width"),
				BORDER_WIDTHS,
				style.borderWidth,
				(value) => this.onChange({ borderWidth: value }),
				(option) => widthIcon(option.value * 250),
			);
			return;
		}

		this.addColor("color", null, context === "box" ? t("Stroke color") : t("Color"), "✎", style, false);
		this.addChoice(
			t("Stroke width"),
			STROKE_WIDTHS,
			style.strokeWidth,
			(value) => this.onChange({ strokeWidth: value }),
			(option) => widthIcon(option.value * 250),
		);
		this.addChoice(
			t("Line style"),
			DASHES,
			style.dash,
			(value) => this.onChange({ dash: value }),
			(option) => dashIcon(option.value),
		);
		if (context === "box") {
			this.addColor("fill", "fillOpacity", t("Fill"), "◼", style, true);
		}
		if (context === "arrow") {
			this.addDivider();
			this.addChoice(
				t("Start of arrow"),
				ARROW_HEADS,
				style.startHead,
				(value) => this.onChange({ startHead: value }),
				(option) => arrowIcon(option.value, "none"),
			);
			this.addChoice(
				t("End of arrow"),
				ARROW_HEADS,
				style.endHead,
				(value) => this.onChange({ endHead: value }),
				(option) => arrowIcon("none", option.value),
			);
		}
	}

	destroy(): void {
		this.closeOpenPopover?.();
	}

	private addDivider(): void {
		const divider = document.createElement("span");
		divider.className = "nn-editor-toolbar__divider";
		this.el.appendChild(divider);
	}

	/** A button + popover pair; `fillPopover` builds the popover's content
	 * each time it opens. */
	private addPopoverControl(title: string, buttonContent: Node, fillPopover: (popover: HTMLElement, close: () => void) => void): void {
		const wrapper = document.createElement("div");
		wrapper.className = "nn-annotation-style-bar__control";

		const button = document.createElement("button");
		button.type = "button";
		button.className = "nn-annotated-image__mode-btn";
		button.title = title;
		button.setAttribute("aria-label", title);
		button.setAttribute("aria-haspopup", "true");
		button.appendChild(buttonContent);
		wrapper.appendChild(button);
		this.el.appendChild(wrapper);

		button.addEventListener("click", (event) => {
			event.stopPropagation();
			const wasOpen = button.classList.contains("is-active");
			this.closeOpenPopover?.();
			if (wasOpen) {
				return;
			}

			const popover = document.createElement("div");
			popover.className = "nn-annotation-style-bar__popover";
			popover.setAttribute("role", "menu");
			popover.setAttribute("aria-label", title);
			const close = (): void => {
				popover.remove();
				button.classList.remove("is-active");
				document.removeEventListener("pointerdown", onOutsidePointerDown, true);
				document.removeEventListener("keydown", onKeyDown, true);
				if (this.closeOpenPopover === close) {
					this.closeOpenPopover = null;
				}
			};
			const onOutsidePointerDown = (outsideEvent: PointerEvent): void => {
				if (!wrapper.contains(outsideEvent.target as Node)) {
					close();
				}
			};
			const onKeyDown = (keyEvent: KeyboardEvent): void => {
				if (keyEvent.key === "Escape") {
					keyEvent.preventDefault();
					keyEvent.stopPropagation();
					close();
				}
			};
			fillPopover(popover, close);
			wrapper.appendChild(popover);
			button.classList.add("is-active");
			document.addEventListener("pointerdown", onOutsidePointerDown, true);
			document.addEventListener("keydown", onKeyDown, true);
			this.closeOpenPopover = close;
		});
	}

	private addChoice<T extends string | number, O extends { value: T; label: string }>(
		title: string,
		options: O[],
		current: T,
		choose: (value: T) => void,
		icon: (option: O) => Node,
	): void {
		// Numeric sizes round-trip through a multiply/divide (see
		// scaleStyleSizes()), so compare them with a tolerance.
		const matches = (value: T): boolean => (typeof value === "number" ? Math.abs(value - (current as number)) < 1e-9 : value === current);
		const currentOption = options.find((option) => matches(option.value)) ?? options[0];
		this.addPopoverControl(`${title}: ${currentOption.label}`, icon(currentOption), (popover, close) => {
			popover.classList.add("nn-annotation-style-bar__popover--list");
			for (const option of options) {
				const item = document.createElement("button");
				item.type = "button";
				item.className = "nn-annotation-style-bar__option";
				item.setAttribute("role", "menuitemradio");
				item.setAttribute("aria-checked", String(matches(option.value)));
				item.classList.toggle("is-active", matches(option.value));
				const iconWrapper = document.createElement("span");
				iconWrapper.className = "nn-annotation-style-bar__option-icon";
				iconWrapper.appendChild(icon(option));
				const label = document.createElement("span");
				label.textContent = option.label;
				item.append(iconWrapper, label);
				item.addEventListener("click", (event) => {
					event.stopPropagation();
					close();
					choose(option.value);
				});
				popover.appendChild(item);
			}
		});
	}

	/** A color button (a glyph over a bar of the current color) whose
	 * popover has the palette, "None" when `allowNone`, a custom color
	 * picker, and - for a fill/background - an opacity row. */
	private addColor(key: ColorKey, opacityKey: OpacityKey | null, title: string, glyph: string, style: AnnotationStyle, allowNone: boolean): void {
		const current = style[key];
		const content = document.createElement("span");
		content.className = "nn-annotation-style-bar__color-icon";
		const glyphEl = document.createElement("span");
		glyphEl.textContent = glyph;
		const bar = document.createElement("span");
		bar.className = "nn-annotation-style-bar__color-bar";
		setSwatchColor(bar, current);
		content.append(glyphEl, bar);

		const currentLabel = current === null ? t("None") : (COLOR_PALETTE.find((entry) => entry.value === current)?.label ?? current);
		this.addPopoverControl(`${title}: ${currentLabel}`, content, (popover, close) => {
			const grid = document.createElement("div");
			grid.className = "nn-annotation-style-bar__swatches";
			const choose = (value: string | null): void => {
				close();
				this.onChange({ [key]: value } as Partial<AnnotationStyle>);
			};
			if (allowNone) {
				grid.appendChild(this.buildSwatch(null, t("None"), current === null, choose));
			}
			for (const entry of COLOR_PALETTE) {
				grid.appendChild(this.buildSwatch(entry.value, entry.label, entry.value === current, choose));
			}
			popover.appendChild(grid);

			const custom = document.createElement("label");
			custom.className = "nn-annotation-style-bar__custom";
			custom.textContent = t("Custom");
			const input = document.createElement("input");
			input.type = "color";
			input.value = current ?? "#000000";
			// English reads "Custom text color"; other languages keep the title as written.
			input.setAttribute("aria-label", t("Custom {what}", { what: currentLanguage() === "en" ? title.toLowerCase() : title }));
			// "change", not "input": fires once when the picker is closed,
			// rather than on every intermediate color while dragging, each of
			// which would otherwise become its own undo step and upload.
			input.addEventListener("change", () => choose(input.value));
			custom.appendChild(input);
			popover.appendChild(custom);

			if (opacityKey) {
				const row = document.createElement("div");
				row.className = "nn-annotation-style-bar__opacity";
				row.setAttribute("role", "group");
				row.setAttribute("aria-label", t("Opacity"));
				for (const option of OPACITIES) {
					const button = document.createElement("button");
					button.type = "button";
					button.className = "nn-annotation-style-bar__opacity-option";
					button.textContent = option.label;
					button.title = t("Opacity {value}", { value: option.label });
					button.classList.toggle("is-active", style[opacityKey] === option.value);
					button.setAttribute("aria-pressed", String(style[opacityKey] === option.value));
					button.addEventListener("click", (event) => {
						event.stopPropagation();
						close();
						// Choosing an opacity with no color set yet would have no
						// visible effect - pick the stroke color as a starting fill.
						const patch: Partial<AnnotationStyle> = { [opacityKey]: option.value };
						if (current === null) {
							patch[key] = style.color;
						}
						this.onChange(patch);
					});
					row.appendChild(button);
				}
				popover.appendChild(row);
			}
		});
	}

	private buildSwatch(value: string | null, label: string, active: boolean, choose: (value: string | null) => void): HTMLButtonElement {
		const swatch = document.createElement("button");
		swatch.type = "button";
		swatch.className = "nn-annotation-style-bar__swatch";
		swatch.title = label;
		swatch.setAttribute("aria-label", label);
		swatch.setAttribute("aria-pressed", String(active));
		swatch.classList.toggle("is-active", active);
		setSwatchColor(swatch, value);
		swatch.addEventListener("click", (event) => {
			event.stopPropagation();
			choose(value);
		});
		return swatch;
	}
}

/** Paints a swatch in `color`, or as a "none" swatch (white with a red
 * diagonal slash) for null. */
function setSwatchColor(el: HTMLElement, color: string | null): void {
	el.classList.toggle("is-none", color === null);
	el.style.background = color ?? "";
}

function svgIcon(): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg") as SVGSVGElement;
	svg.setAttribute("viewBox", "0 0 20 20");
	svg.setAttribute("width", "18");
	svg.setAttribute("height", "18");
	svg.setAttribute("aria-hidden", "true");
	return svg;
}

function iconLine(svg: SVGSVGElement, y: number, x1: number, x2: number, width: number, dash?: StrokeDash): void {
	const line = document.createElementNS(SVG_NS, "line");
	line.setAttribute("x1", String(x1));
	line.setAttribute("y1", String(y));
	line.setAttribute("x2", String(x2));
	line.setAttribute("y2", String(y));
	line.setAttribute("stroke", "currentColor");
	line.setAttribute("stroke-width", String(width));
	line.setAttribute("stroke-linecap", "round");
	if (dash === "dashed") {
		line.setAttribute("stroke-dasharray", "4 3");
	} else if (dash === "dotted") {
		line.setAttribute("stroke-dasharray", "0 4");
	}
	svg.appendChild(line);
}

function widthIcon(px: number): Node {
	const svg = svgIcon();
	if (px === 0) {
		const text = document.createElementNS(SVG_NS, "text");
		text.setAttribute("x", "10");
		text.setAttribute("y", "14");
		text.setAttribute("text-anchor", "middle");
		text.setAttribute("font-size", "12");
		text.setAttribute("fill", "currentColor");
		text.textContent = "∅";
		svg.appendChild(text);
		return svg;
	}
	iconLine(svg, 10, 3, 17, Math.max(1, Math.min(px, 7)));
	return svg;
}

function dashIcon(dash: StrokeDash): Node {
	const svg = svgIcon();
	iconLine(svg, 10, 2, 18, 2, dash);
	return svg;
}

function alignIcon(align: TextAlign): Node {
	const svg = svgIcon();
	const lengths = [14, 9, 12];
	lengths.forEach((length, index) => {
		const x1 = align === "left" ? 3 : align === "right" ? 17 - length : 10 - length / 2;
		iconLine(svg, 5 + index * 5, x1, x1 + length, 1.6);
	});
	return svg;
}

/** Previews a head style by rendering a real arrow shape through the same
 * renderer the image uses, so the icon always matches the result. */
function arrowIcon(startHead: ArrowHead, endHead: ArrowHead): Node {
	const svg = svgIcon();
	svg.setAttribute("viewBox", "0 0 1 1");
	const arrow = renderShapeToSvg({ id: "icon", type: "arrow", x1: 0.12, y1: 0.5, x2: 0.88, y2: 0.5, width: 0.07, color: "#000000", startHead, endHead });
	// The renderer only accepts a hex color - swap in currentColor so the
	// icon follows the button's own (e.g. active/inverted) text color.
	for (const el of Array.from(arrow.querySelectorAll("[stroke='#000000'], [fill='#000000']"))) {
		if (el.getAttribute("stroke") === "#000000") {
			el.setAttribute("stroke", "currentColor");
		}
		if (el.getAttribute("fill") === "#000000") {
			el.setAttribute("fill", "currentColor");
		}
	}
	svg.appendChild(arrow);
	return svg;
}

function fontIcon(css: string): Node {
	const span = document.createElement("span");
	span.className = "nn-annotation-style-bar__text-icon";
	span.style.fontFamily = css;
	span.textContent = "Aa";
	return span;
}

function textIcon(text: string): Node {
	const span = document.createElement("span");
	span.className = "nn-annotation-style-bar__text-icon";
	span.textContent = text;
	return span;
}
