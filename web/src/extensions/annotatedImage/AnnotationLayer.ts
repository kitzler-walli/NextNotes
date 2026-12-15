import type { AnnotationShape, TextShape } from "@nextnotes/shared";
import { applyStyleToShape, styleFromShape, type AnnotationStyle } from "./annotationStyle";
import { SVG_NS, boundingBoxOf, createAnnotationSvg, renderShapeToSvg } from "./renderShape";

export type ToolMode = "select" | "freehand" | "line" | "arrow" | "rect" | "ellipse" | "diamond" | "text";

/** Every tool that's drawn by dragging out two corners/endpoints. */
type TwoPointMode = "line" | "arrow" | "rect" | "ellipse" | "diamond";

function isTwoPointMode(mode: ToolMode): mode is TwoPointMode {
	return mode === "line" || mode === "arrow" || mode === "rect" || mode === "ellipse" || mode === "diamond";
}

/** Which grip of a selected shape is being dragged - a box corner, or one
 * end of a line/arrow. */
type HandleId = "nw" | "ne" | "sw" | "se" | "start" | "end";

export interface TextEditResult {
	content: string;
	widthFrac: number;
	heightFrac: number;
}

export interface AnnotationLayerOptions {
	/** Fires with the full shapes array whenever a shape is added, moved,
	 * or deleted - the caller is responsible for persisting it (and for
	 * pushing undo history) exactly once per commit. */
	onShapesCommitted: (shapes: AnnotationShape[]) => void;
	/** AnnotationLayer only handles geometry/selection - text CONTENT entry
	 * reuses the parent view's inline contenteditable overlay (see
	 * startTextEdit() in AnnotatedImageView.ts) rather than duplicating that
	 * UI here. `initial` carries an existing text shape's content/size when
	 * editing one via double-click, or null when placing a brand new one.
	 * Resolves to null if the edit was cancelled (Escape) - nothing is
	 * created, and an existing label keeps its previous text - or to empty
	 * `content` if the user cleared the text (no shape is created, or an
	 * existing one being edited is deleted). */
	editText: (xFrac: number, yFrac: number, initial: TextEditResult | null, style: AnnotationStyle) => Promise<TextEditResult | null>;
	/** intrinsicWidth / intrinsicHeight - see createAnnotationSvg() for
	 * how the layer's coordinate space uses it. */
	imageAspectRatio: number;
	/** The style panel's current values (see StyleBar.ts), read whenever a
	 * new shape is created. */
	getStyle: () => AnnotationStyle;
	/** Fires whenever the selected shape changes - a different shape, none,
	 * or the same shape with new geometry/style - so the style panel can
	 * show the selected shape's own values. */
	onSelectionChange: (shape: AnnotationShape | null) => void;
}

/** Minimum drag distance (in fraction units) for a line/arrow/rect to be
 * kept - below this a "drag" is really just a click with a hand tremor,
 * and keeping a near-zero-size shape would just add invisible clutter. */
const MIN_DRAG = 0.005;

/** Smallest size (in fraction units) a text box can be resized down to -
 * any smaller and there's no longer anything visible to grab. */
const MIN_TEXT_BOX = 0.03;

/** Deep-copies and shifts every coordinate in a shape by (dxFrac, dyFrac) -
 * used for dragging a selected shape in "select" mode. */
function translateShape(shape: AnnotationShape, dxFrac: number, dyFrac: number): AnnotationShape {
	switch (shape.type) {
		case "freehand":
			return { ...shape, points: shape.points.map(([x, y, p]) => [x + dxFrac, y + dyFrac, p]) };
		case "line":
		case "arrow":
		case "rect":
		case "ellipse":
		case "diamond":
			return { ...shape, x1: shape.x1 + dxFrac, y1: shape.y1 + dyFrac, x2: shape.x2 + dxFrac, y2: shape.y2 + dyFrac };
		case "text":
			return { ...shape, x: shape.x + dxFrac, y: shape.y + dyFrac };
	}
}

/** Reduces (dxFrac, dyFrac) as needed so the shape's bounding box can't be
 * dragged past the image's own 0-1 edges - without this, a shape could be
 * thrown fully outside the visible image (confirmed via hands-on testing:
 * a drag landed a shape at y=1.5, 150% of the image's own height) and
 * become unreachable except through Undo, with nothing on the image
 * itself to click. Lets the shape slide right up to an edge, just not
 * past it. */
function clampTranslation(shape: AnnotationShape, dxFrac: number, dyFrac: number): { dx: number; dy: number } {
	const [minX, minY, maxX, maxY] = boundingBoxOf(shape);
	let dx = dxFrac;
	let dy = dyFrac;
	if (minX + dx < 0) {
		dx = -minX;
	} else if (maxX + dx > 1) {
		dx = 1 - maxX;
	}
	if (minY + dy < 0) {
		dy = -minY;
	} else if (maxY + dy > 1) {
		dy = 1 - maxY;
	}
	return { dx, dy };
}

/** A text box's final placement once its editor commits: moved up/left
 * as needed so it stays inside the image - confirmed via hands-on testing
 * that a label near the bottom edge could otherwise grow past it while
 * being typed, and end up partly cut off. */
function fitTextBox(x: number, y: number, width: number, height: number): { x: number; y: number; width: number; height: number } {
	const fittedWidth = Math.min(width, 1);
	const fittedHeight = Math.min(height, 1);
	return {
		x: Math.max(0, Math.min(x, 1 - fittedWidth)),
		y: Math.max(0, Math.min(y, 1 - fittedHeight)),
		width: fittedWidth,
		height: fittedHeight,
	};
}

function clamp01(value: number): number {
	return Math.min(1, Math.max(0, value));
}

/** The shape after dragging one of its handles to (x, y). Box corners move
 * that one corner and keep the opposite one fixed; line/arrow handles move
 * that one endpoint. */
function resizeShape(shape: AnnotationShape, handle: HandleId, x: number, y: number): AnnotationShape {
	x = clamp01(x);
	y = clamp01(y);
	switch (shape.type) {
		case "freehand":
			return shape;
		case "line":
		case "arrow":
			return handle === "start" ? { ...shape, x1: x, y1: y } : { ...shape, x2: x, y2: y };
		case "rect":
		case "ellipse":
		case "diamond": {
			const [minX, minY, maxX, maxY] = boundingBoxOf(shape);
			const x1 = handle === "nw" || handle === "sw" ? x : minX;
			const x2 = handle === "ne" || handle === "se" ? x : maxX;
			const y1 = handle === "nw" || handle === "ne" ? y : minY;
			const y2 = handle === "sw" || handle === "se" ? y : maxY;
			return { ...shape, x1, y1, x2, y2 };
		}
		case "text": {
			let [minX, minY, maxX, maxY] = boundingBoxOf(shape);
			if (handle === "nw" || handle === "sw") {
				minX = Math.min(x, maxX - MIN_TEXT_BOX);
			} else {
				maxX = Math.max(x, minX + MIN_TEXT_BOX);
			}
			if (handle === "nw" || handle === "ne") {
				minY = Math.min(y, maxY - MIN_TEXT_BOX);
			} else {
				maxY = Math.max(y, minY + MIN_TEXT_BOX);
			}
			return { ...shape, x: minX, y: minY, width: maxX - minX, height: maxY - minY };
		}
	}
}

function handlesOf(shape: AnnotationShape): { id: HandleId; x: number; y: number }[] {
	switch (shape.type) {
		case "freehand":
			return [];
		case "line":
		case "arrow":
			return [
				{ id: "start", x: shape.x1, y: shape.y1 },
				{ id: "end", x: shape.x2, y: shape.y2 },
			];
		default: {
			const [minX, minY, maxX, maxY] = boundingBoxOf(shape);
			return [
				{ id: "nw", x: minX, y: minY },
				{ id: "ne", x: maxX, y: minY },
				{ id: "sw", x: minX, y: maxY },
				{ id: "se", x: maxX, y: maxY },
			];
		}
	}
}

/**
 * Renders freehand strokes, lines, arrows, boxes, and text labels as
 * real SVG elements (not a flat raster canvas) inside a 0-1 x 0-1
 * viewBox, so every coordinate is a plain fraction of the image's own
 * size - the same convention every other coordinate on this node already
 * uses - and resizing the image rescales every shape for free via the
 * SVG's own viewBox scaling, no recalculation needed.
 *
 * Being real elements (not pixels) is what makes individual shapes
 * selectable/movable/deletable at all: a raster canvas has no concept of
 * "the third stroke", only pixels.
 */
export class AnnotationLayer {
	private readonly svg: SVGSVGElement;
	private readonly shapesGroup: SVGGElement;
	private readonly draftGroup: SVGGElement;
	private shapes: AnnotationShape[] = [];
	private mode: ToolMode = "select";
	private selectedId: string | null = null;
	/** A shape not drawn in the main layer right now - the text shape
	 * whose inline editor is open (which draws it instead), or a shape
	 * whose handle is being dragged (drawn as the draft instead). */
	private hiddenId: string | null = null;
	/** The last shape reported via onSelectionChange - compared by
	 * identity, since every edit to a shape replaces its object. */
	private lastReportedSelection: AnnotationShape | null = null;

	// Active-gesture state (drawing a new shape, dragging an existing one,
	// or dragging one of its handles) - null whenever no pointer gesture is
	// in progress.
	private draft:
		| { kind: "draw"; points: [number, number, number][] }
		| { kind: "drag"; shapeId: string; startX: number; startY: number }
		| { kind: "handle"; shapeId: string; handle: HandleId; startX: number; startY: number }
		| null = null;

	// Manual double-click detection - see the pointerdown handler's own
	// comment for why this can't just be a native "dblclick" listener.
	private lastPointerDownShapeId: string | null = null;
	private lastPointerDownTime = 0;
	private static readonly DOUBLE_CLICK_MS = 400;

	constructor(
		private readonly container: HTMLElement,
		private readonly options: AnnotationLayerOptions,
	) {
		this.svg = createAnnotationSvg(options.imageAspectRatio);
		this.svg.classList.add("nn-annotation-layer");
		this.svg.setAttribute("tabindex", "-1");
		// The annotatedImage node itself is draggable (see the shared
		// schema - lets the whole image be reordered within the note by
		// dragging it). Without this, any drag gesture on this layer -
		// drawing a shape, or moving a selected one - gets hijacked by the
		// browser's native drag-and-drop instead of reaching pointermove/
		// pointerup below: a real drag (unlike a synthetic single
		// dispatchEvent) triggers native dnd detection, which fires
		// `pointercancel` mid-gesture (corrupting whatever shape was being
		// drawn/moved with garbage coordinates) and drops the whole image
		// node back onto itself as a native DnD drop target (duplicating
		// it). This is the exact same fix already applied to InkCanvas
		// (this layer's predecessor) and the resize handle - lost when
		// InkCanvas was rewritten into this class and never re-added.
		this.svg.setAttribute("draggable", "false");
		this.svg.addEventListener("dragstart", (event) => event.preventDefault());

		this.shapesGroup = document.createElementNS(SVG_NS, "g") as SVGGElement;
		this.svg.appendChild(this.shapesGroup);
		this.draftGroup = document.createElementNS(SVG_NS, "g") as SVGGElement;
		this.draftGroup.setAttribute("opacity", "0.6");
		this.svg.appendChild(this.draftGroup);

		container.appendChild(this.svg);

		this.svg.addEventListener("pointerdown", this.handlePointerDown);
		this.svg.addEventListener("pointermove", this.handlePointerMove);
		this.svg.addEventListener("pointerup", this.handlePointerUp);
		this.svg.addEventListener("pointerleave", this.handlePointerUp);
		window.addEventListener("keydown", this.handleKeyDown);
	}

	setMode(mode: ToolMode): void {
		this.mode = mode;
		this.deselect();
		this.lastPointerDownShapeId = null;
	}

	setShapes(shapes: AnnotationShape[]): void {
		this.shapes = shapes;
		this.selectedId = null;
		this.render();
	}

	getShapes(): AnnotationShape[] {
		return this.shapes;
	}

	/** Called when the whole image is deselected, so a shape's selection
	 * outline and handles don't linger on an image that's no longer active. */
	clearSelection(): void {
		this.deselect();
		// A click away from the image ends any double-click in progress -
		// otherwise click shape, click elsewhere, click the same shape
		// again quickly counted as a double-click and opened its editor.
		this.lastPointerDownShapeId = null;
	}

	hasSelection(): boolean {
		return this.selectedId !== null;
	}

	getSelectedShape(): AnnotationShape | null {
		return this.shapes.find((shape) => shape.id === this.selectedId) ?? null;
	}

	/** Applies a changed style panel value to the selected shape (if any),
	 * as one undoable commit, keeping it selected. */
	applyStyleToSelected(style: Partial<AnnotationStyle>): void {
		const selected = this.getSelectedShape();
		if (!selected) {
			return;
		}
		const updated = applyStyleToShape(selected, style);
		const before = styleFromShape(selected);
		const after = styleFromShape(updated);
		if (Object.keys(after).every((key) => before[key as keyof AnnotationStyle] === after[key as keyof AnnotationStyle])) {
			return;
		}
		this.commit(
			this.shapes.map((shape) => (shape.id === selected.id ? updated : shape)),
			selected.id,
		);
	}

	deleteSelected(): void {
		if (!this.selectedId) {
			return;
		}
		this.commit(this.shapes.filter((shape) => shape.id !== this.selectedId));
	}

	destroy(): void {
		window.removeEventListener("keydown", this.handleKeyDown);
		this.svg.remove();
	}

	private commit(shapes: AnnotationShape[], keepSelectedId: string | null = null): void {
		this.shapes = shapes;
		this.selectedId = keepSelectedId;
		this.render();
		this.options.onShapesCommitted(this.shapes);
	}

	private deselect(): void {
		if (this.selectedId !== null) {
			this.selectedId = null;
			this.render();
		}
	}

	private pointFromEvent(event: PointerEvent): [number, number] {
		const rect = this.svg.getBoundingClientRect();
		return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height];
	}

	private readonly handlePointerDown = (event: PointerEvent): void => {
		// Also suppresses the browser's own default mousedown-triggered
		// focus reassignment, which otherwise raced the Text tool's
		// synchronous editorBox.focus() call (see AnnotatedImageView.ts's
		// startTextEdit()) and won, leaving focus on this SVG instead of the
		// new text box.
		//
		// This preventDefault() has a second, less obvious effect confirmed
		// via hands-on testing: per the Pointer Events spec, cancelling a
		// pointerdown suppresses the compatibility mouse events a browser
		// would otherwise synthesize from it (mousedown/mouseup/click, and
		// therefore dblclick too, which is derived from two synthesized
		// clicks). A native "dblclick" listener on this SVG can therefore
		// never fire at all - double-clicking a text shape to edit it is
		// instead detected manually below, from pointerdown timing.
		event.preventDefault();
		// preventDefault() on a mousedown/pointerdown also suppresses the
		// browser's own default focus-shifting behavior for that click -
		// confirmed via hands-on testing that selecting a shape (a click
		// with nothing to type into, unlike the Text tool's own
		// editorBox.focus() a few lines below) left focus wherever it
		// already was (often the note's own ProseMirror root), so Delete/
		// Backspace deleted note text or the whole image instead of the
		// selected shape - stopEvent() below only gets consulted for
		// keydowns whose target is actually within THIS node view's own
		// DOM, which never happened while focus stayed elsewhere. Focusing
		// the SVG itself (already tabindex="-1", so this is a valid
		// explicit focus target) fixes that targeting for every mode, not
		// just "select".
		this.svg.focus({ preventScroll: true });
		const [x, y] = this.pointFromEvent(event);
		this.svg.setPointerCapture(event.pointerId);

		if (this.mode === "select") {
			const handleEl = (event.target as Element).closest<SVGElement>("[data-handle]");
			const selected = this.getSelectedShape();
			if (handleEl && selected) {
				this.draft = { kind: "handle", shapeId: selected.id, handle: handleEl.dataset.handle as HandleId, startX: x, startY: y };
				this.hiddenId = selected.id;
				this.render();
				this.renderDraft(selected);
				return;
			}

			const shapeId = (event.target as Element).closest<SVGElement>("[data-shape-id]")?.dataset.shapeId;
			if (!shapeId) {
				this.lastPointerDownShapeId = null;
				this.deselect();
				this.render();
				return;
			}

			const now = Date.now();
			const isDoubleClick = shapeId === this.lastPointerDownShapeId && now - this.lastPointerDownTime < AnnotationLayer.DOUBLE_CLICK_MS;
			this.lastPointerDownTime = now;
			if (isDoubleClick) {
				// Consumed so a rapid third click isn't ALSO treated as a
				// double-click of the same stale pair.
				this.lastPointerDownShapeId = null;
				const shape = this.shapes.find((candidate) => candidate.id === shapeId);
				if (shape?.type === "text") {
					this.editExistingTextShape(shape);
					return;
				}
			} else {
				this.lastPointerDownShapeId = shapeId;
			}

			this.selectedId = shapeId;
			this.draft = { kind: "drag", shapeId, startX: x, startY: y };
			this.render();
			return;
		}

		if (this.mode === "text") {
			void this.options.editText(x, y, null, this.options.getStyle()).then((result) => {
				if (!result?.content) {
					return;
				}
				// The style is read again here, not captured when the editor
				// opened - it can be changed from the style panel while typing.
				const style = this.options.getStyle();
				const shape = applyStyleToShape(
					{
						id: crypto.randomUUID(),
						type: "text",
						...fitTextBox(x, y, result.widthFrac, result.heightFrac),
						content: result.content,
						color: style.color,
						fontSize: style.fontSize,
					},
					style,
				);
				this.commit([...this.shapes, shape]);
			});
			return;
		}

		if (this.mode === "freehand") {
			this.draft = { kind: "draw", points: [[x, y, event.pressure > 0 ? event.pressure : 0.5]] };
		} else {
			// line/arrow/rect all just need a start+end point, rendered
			// live as the drag progresses - reuse the same "draw" draft
			// shape, storing exactly two points (start, current).
			this.draft = {
				kind: "draw",
				points: [
					[x, y, 0.5],
					[x, y, 0.5],
				],
			};
		}
		this.renderDraft();
	};

	private readonly handlePointerMove = (event: PointerEvent): void => {
		if (!this.draft) {
			return;
		}
		const [x, y] = this.pointFromEvent(event);

		if (this.draft.kind === "drag") {
			const shapeId = this.draft.shapeId;
			const original = this.shapes.find((shape) => shape.id === shapeId);
			if (original) {
				const { dx, dy } = clampTranslation(original, x - this.draft.startX, y - this.draft.startY);
				this.renderDraft(translateShape(original, dx, dy));
			}
			return;
		}

		if (this.draft.kind === "handle") {
			const draft = this.draft;
			const original = this.shapes.find((shape) => shape.id === draft.shapeId);
			if (original) {
				this.renderDraft(resizeShape(original, draft.handle, x, y));
			}
			return;
		}

		if (this.mode === "freehand") {
			this.draft.points.push([x, y, event.pressure > 0 ? event.pressure : 0.5]);
		} else {
			this.draft.points[1] = [x, y, 0.5];
		}
		this.renderDraft();
	};

	private readonly handlePointerUp = (event: PointerEvent): void => {
		if (!this.draft) {
			return;
		}
		const [x, y] = this.pointFromEvent(event);

		if (this.draft.kind === "drag") {
			const rawDx = x - this.draft.startX;
			const rawDy = y - this.draft.startY;
			const shapeId = this.draft.shapeId;
			this.draft = null;
			this.clearDraft();
			if (Math.abs(rawDx) < MIN_DRAG && Math.abs(rawDy) < MIN_DRAG) {
				// A click, not a drag - keep the selection, don't commit a no-op move.
				this.render();
				return;
			}
			const original = this.shapes.find((shape) => shape.id === shapeId);
			const { dx, dy } = original ? clampTranslation(original, rawDx, rawDy) : { dx: rawDx, dy: rawDy };
			this.commit(
				this.shapes.map((shape) => (shape.id === shapeId ? translateShape(shape, dx, dy) : shape)),
				shapeId,
			);
			return;
		}

		if (this.draft.kind === "handle") {
			const { shapeId, handle, startX, startY } = this.draft;
			const original = this.shapes.find((shape) => shape.id === shapeId);
			this.draft = null;
			this.hiddenId = null;
			this.clearDraft();
			if (!original || (Math.abs(x - startX) < MIN_DRAG && Math.abs(y - startY) < MIN_DRAG)) {
				this.render();
				return;
			}
			const resized = resizeShape(original, handle, x, y);
			this.commit(
				this.shapes.map((shape) => (shape.id === shapeId ? resized : shape)),
				shapeId,
			);
			return;
		}

		const points = this.draft.points;
		this.draft = null;
		this.clearDraft();

		if (this.mode === "freehand") {
			if (points.length > 1) {
				this.commit([...this.shapes, this.buildDrawnShape(crypto.randomUUID(), points)]);
			}
			return;
		}

		const [x1, y1] = points[0];
		if (Math.abs(x - x1) < MIN_DRAG && Math.abs(y - y1) < MIN_DRAG) {
			return;
		}
		if (isTwoPointMode(this.mode)) {
			this.commit([...this.shapes, this.buildDrawnShape(crypto.randomUUID(), [points[0], [x, y, 0.5]])]);
		}
	};

	/** The shape the current drawing tool makes from `points` (every
	 * freehand sample, or a two-point tool's start and end), styled with
	 * the panel's current values - used for both the live draft preview and
	 * the final committed shape, so they can't differ. */
	private buildDrawnShape(id: string, points: [number, number, number][]): AnnotationShape {
		const style = this.options.getStyle();
		const base = { id, color: style.color, width: style.strokeWidth };
		if (this.mode === "freehand") {
			return applyStyleToShape({ ...base, type: "freehand", points }, style);
		}
		const [x1, y1] = points[0];
		const [x2, y2] = points[points.length - 1];
		const type = isTwoPointMode(this.mode) ? this.mode : "line";
		return applyStyleToShape({ ...base, type, x1, y1, x2, y2 }, style);
	}

	/** Re-opens the inline text editor for an existing text shape in place -
	 * the only way to change already-placed text, triggered by the manual
	 * double-click detection in handlePointerDown (a single click in
	 * "select" mode is reserved for selecting/dragging, shared with every
	 * other shape type). Clearing the text to empty deletes the shape,
	 * matching how the pin feature this replaced used to treat an emptied
	 * annotation. */
	private editExistingTextShape(shape: TextShape): void {
		const style = { ...this.options.getStyle(), ...styleFromShape(shape) };
		this.selectedId = shape.id;
		this.hiddenId = shape.id;
		this.render();
		void this.options.editText(shape.x, shape.y, { content: shape.content, widthFrac: shape.width, heightFrac: shape.height }, style).then((result) => {
			if (this.hiddenId === shape.id) {
				this.hiddenId = null;
			}
			if (!result) {
				// Cancelled - just show the untouched label again.
				this.render();
				return;
			}
			if (!result.content) {
				this.commit(this.shapes.filter((candidate) => candidate.id !== shape.id));
				return;
			}
			// Looked up again rather than reusing `shape`: the style panel
			// can restyle it while its editor is open (see
			// applyStyleToSelected()), and those changes must survive.
			const current = this.shapes.find((candidate) => candidate.id === shape.id);
			if (!current || current.type !== "text") {
				return;
			}
			const updated: TextShape = { ...current, content: result.content, ...fitTextBox(current.x, current.y, result.widthFrac, result.heightFrac) };
			this.commit(
				this.shapes.map((candidate) => (candidate.id === shape.id ? updated : candidate)),
				shape.id,
			);
		});
	}

	private readonly handleKeyDown = (event: KeyboardEvent): void => {
		if ((event.key === "Delete" || event.key === "Backspace") && this.selectedId && this.mode === "select") {
			// Only when focus isn't in a text field elsewhere on the page
			// (e.g. the text shape's own inline editor, or the note's own
			// text) - this listener is on `window`, not scoped to the SVG,
			// since the SVG itself isn't a natural focus target during a
			// click-to-select gesture. isContentEditable also covers the
			// text shape editor's plain <div contenteditable> (see
			// startTextEdit() in AnnotatedImageView.ts), which is neither a
			// TEXTAREA nor an INPUT.
			const active = document.activeElement as HTMLElement | null;
			if (active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || active.isContentEditable)) {
				return;
			}
			event.preventDefault();
			this.deleteSelected();
		}
	};

	private clearDraft(): void {
		this.draftGroup.replaceChildren();
	}

	private renderDraft(overrideShape?: AnnotationShape): void {
		this.clearDraft();
		if (overrideShape) {
			this.draftGroup.appendChild(renderShapeToSvg(overrideShape, this.options.imageAspectRatio));
			return;
		}
		if (!this.draft || this.draft.kind !== "draw") {
			return;
		}
		if (this.mode === "freehand" || isTwoPointMode(this.mode)) {
			this.draftGroup.appendChild(renderShapeToSvg(this.buildDrawnShape("draft", this.draft.points), this.options.imageAspectRatio));
		}
	}

	private render(): void {
		this.shapesGroup.replaceChildren();
		let selected: AnnotationShape | null = null;
		for (const shape of this.shapes) {
			if (shape.id === this.selectedId) {
				selected = shape;
			}
			if (shape.id === this.hiddenId) {
				continue;
			}
			const el = renderShapeToSvg(shape, this.options.imageAspectRatio);
			el.dataset.shapeId = shape.id;
			el.classList.toggle("nn-annotation-shape--selected", shape.id === this.selectedId);
			this.shapesGroup.appendChild(el);
		}
		// Drawn after every shape, so a selected shape's handles are never
		// covered by another shape on top of it.
		if (selected && selected.id !== this.hiddenId) {
			this.shapesGroup.appendChild(this.buildSelectionOutline(selected));
			for (const handle of handlesOf(selected)) {
				this.shapesGroup.appendChild(this.buildHandle(handle.id, handle.x, handle.y));
			}
		}
		if (selected !== this.lastReportedSelection) {
			this.lastReportedSelection = selected;
			this.options.onSelectionChange(selected);
		}
	}

	/** A dashed bounding-box outline around the selected shape - the only
	 * visual cue that it's selected (and, unlike ProseMirror's own
	 * NodeSelection earlier in this app, a deliberately visible one). */
	private buildSelectionOutline(shape: AnnotationShape): SVGElement {
		const ar = this.options.imageAspectRatio;
		const [minX, minY, maxX, maxY] = boundingBoxOf(shape);
		const el = document.createElementNS(SVG_NS, "rect");
		const pad = 0.015;
		el.setAttribute("x", String(minX * ar - pad));
		el.setAttribute("y", String(minY - pad));
		el.setAttribute("width", String(Math.max(0, (maxX - minX) * ar + pad * 2)));
		el.setAttribute("height", String(Math.max(0, maxY - minY + pad * 2)));
		el.setAttribute("class", "nn-annotation-selection-outline");
		return el;
	}

	/** A grip on the selected shape (see handlesOf()) - drag it to resize a
	 * box/text box or move one end of a line/arrow. */
	private buildHandle(id: HandleId, x: number, y: number): SVGElement {
		// Kept fully inside the image: the wrapper clips at the image's
		// edges, and confirmed via hands-on testing that a mousedown on the
		// clipped-away half of a handle sitting on the edge landed on the
		// image node itself instead, starting ProseMirror's native node drag
		// (after which typing replaced the whole image).
		const r = 0.014;
		const ar = this.options.imageAspectRatio;
		const el = document.createElementNS(SVG_NS, "circle");
		el.setAttribute("cx", String(Math.min(ar - r, Math.max(r, x * ar))));
		el.setAttribute("cy", String(Math.min(1 - r, Math.max(r, y))));
		el.setAttribute("r", String(r));
		el.setAttribute("class", `nn-annotation-handle nn-annotation-handle--${id}`);
		el.dataset.handle = id;
		return el;
	}
}

