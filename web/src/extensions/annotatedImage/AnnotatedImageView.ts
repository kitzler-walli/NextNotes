import type { Editor, NodeViewRendererProps } from "@tiptap/core";
import { resolveDisplaySrc } from "../../offline/pendingAssets";
import { isNativeHost, postToHost } from "../../host";
import { icon as renderIcon, type IconName } from "../../ui/icons";
import type { AnnotatedImageAttrs, AnnotationShape } from "@nextnotes/shared";
import { assetsApi } from "../../api/assetsApi";
import { resolveFileId } from "../../offline/outbox";
import { AnnotationLayer, type TextEditResult, type ToolMode } from "./AnnotationLayer";
import { selectTextNear } from "../selectTextNear";
import { sanitizeShapeText } from "./sanitizeShapeText";
import { currentStyle, scaleStyleSizes, sizeScaleFor, styleFromShape, updateCurrentStyle, type AnnotationStyle } from "./annotationStyle";
import { applyTextBoxStyle, aspectRatioOf } from "./renderShape";
import { StyleBar, type StyleContext } from "./StyleBar";
import { t } from "../../i18n";

interface NodeViewReturn {
	dom: HTMLElement;
	update: (updatedNode: NodeViewRendererProps["node"]) => boolean;
	destroy: () => void;
	stopEvent: (event: Event) => boolean;
}

/** A small in-memory undo/redo stack scoped to this one image's own
 * shapes - deliberately separate from the note's own document-wide
 * undo history (Ctrl+Z), since an errant line on one image shouldn't
 * also undo unrelated text edits elsewhere, and vice versa. Not
 * persisted across a reload - a fresh session starts with an empty
 * history, same as most drawing tools' per-document undo stacks do. */
class ShapesHistory {
	private past: AnnotationShape[][] = [];
	private future: AnnotationShape[][] = [];

	/** Call right before applying a new shapes array, with the array that
	 * was active immediately before this change. */
	record(previous: AnnotationShape[]): void {
		this.past.push(previous);
		this.future = [];
	}

	canUndo(): boolean {
		return this.past.length > 0;
	}

	canRedo(): boolean {
		return this.future.length > 0;
	}

	undo(current: AnnotationShape[]): AnnotationShape[] | null {
		const previous = this.past.pop();
		if (!previous) {
			return null;
		}
		this.future.push(current);
		return previous;
	}

	redo(current: AnnotationShape[]): AnnotationShape[] | null {
		const next = this.future.pop();
		if (!next) {
			return null;
		}
		this.past.push(current);
		return next;
	}
}

/**
 * Renders the image + an SVG shape-annotation layer (see
 * AnnotationLayer.ts), all anchored to the image via coordinates
 * normalized to its own intrinsic size (see the shared schema's
 * docblock).
 *
 * Which gesture does what is driven by an explicit tool-button toolbar
 * rather than a click-vs-drag heuristic: neither gesture was
 * discoverable without already knowing it existed, and a heuristic based
 * on click vs. drag distance doesn't give the user any way to *see*
 * which mode they're about to trigger before they commit to a gesture.
 * The toolbar itself only shows once the image is "selected" (see
 * setSelected() below) and floats above the image rather than sitting
 * inline in the note - it doesn't reserve space for every image whether
 * or not anyone is about to annotate it.
 */
export function createAnnotatedImageView(props: NodeViewRendererProps, fileId: number): NodeViewReturn {
	const { node, editor, getPos } = props;

	let currentAttrs = node.attrs as AnnotatedImageAttrs;
	let mode: ToolMode = "select";
	let lastKnownShapes: AnnotationShape[] = [];
	const history = new ShapesHistory();
	/** Set by startTextEdit() while its box is open, cleared once it
	 * commits/cancels - see its own call site for why this needs to be
	 * invoked (not just discarded) before opening a second box. */
	let commitOpenTextEdit: (() => void) | null = null;
	/** True for as long as the inline text shape editor is open - checked
	 * by stopEvent() below, see its own docblock for why every keydown
	 * needs to be suppressed while this is true. */
	let textEditorOpen = false;
	/** Set for exactly one click right after startTextEdit() opens a new
	 * editor. A native "click" event still fires after pointerdown's
	 * preventDefault() (confirmed via hands-on testing - it's specifically
	 * dblclick that gets suppressed, not click), so the very same
	 * interaction that just OPENED an editor (placing a new label, or
	 * double-clicking an existing one open) also bubbles its own click up
	 * to the dom-level listener below - without this flag, that listener's
	 * own "commit if clicking outside the editor" logic (see its own
	 * comment) immediately closed the editor it had just watched get
	 * created, since that click's target is typically the SVG, not the
	 * brand new editor box. */
	let suppressNextDomClickCommit = false;
	/** Set by startTextEdit() while its box is open, so a style panel change
	 * can restyle the box being typed in. */
	let restyleOpenTextEdit: ((next: AnnotationStyle) => void) | null = null;

	const dom = document.createElement("div");
	dom.className = "nn-annotated-image";

	// Two rows: the tool buttons, and under them the style bar (see
	// StyleBar.ts) for the active tool or selected shape.
	const toolbarPanel = document.createElement("div");
	toolbarPanel.className = "nn-annotated-image__toolbar";
	dom.appendChild(toolbarPanel);

	const toolbar = document.createElement("div");
	toolbar.className = "nn-annotated-image__toolbar-row";
	toolbarPanel.appendChild(toolbar);

	// Icon-only and uniformly sized (see .nn-annotated-image__mode-btn) -
	// text labels made each button a different width purely from label
	// length, and this toolbar has too many tools now for labels to fit
	// at all.
	const toolButtonsByMode = new Map<ToolMode, HTMLButtonElement>();

	function addToolButton(iconName: IconName, title: string, ariaLabel: string, targetMode: ToolMode): void {
		const button = document.createElement("button");
		button.type = "button";
		button.className = "nn-annotated-image__mode-btn";
		button.appendChild(renderIcon(iconName, 18));
		button.title = title;
		button.setAttribute("aria-label", ariaLabel);
		button.addEventListener("click", () => setMode(mode === targetMode ? "select" : targetMode));
		toolbar.appendChild(button);
		toolButtonsByMode.set(targetMode, button);
	}

	function addDivider(): void {
		const divider = document.createElement("span");
		divider.className = "nn-editor-toolbar__divider";
		toolbar.appendChild(divider);
	}

	addToolButton("freehand", t("Freehand"), t("Draw freehand ink on this image"), "freehand");
	addToolButton("line", t("Line"), t("Draw a straight line"), "line");
	addToolButton("arrow", t("Arrow"), t("Draw an arrow"), "arrow");
	addToolButton("rectangle", t("Rectangle"), t("Draw a rectangle"), "rect");
	addToolButton("ellipse", t("Ellipse"), t("Draw an ellipse or circle"), "ellipse");
	addToolButton("diamond", t("Diamond"), t("Draw a diamond"), "diamond");
	addToolButton("textLabel", t("Text"), t("Click the image to place a text label"), "text");
	addDivider();

	const undoButton = document.createElement("button");
	undoButton.type = "button";
	undoButton.className = "nn-annotated-image__mode-btn";
	undoButton.appendChild(renderIcon("undo", 18));
	undoButton.title = t("Undo");
	undoButton.setAttribute("aria-label", t("Undo the last annotation change"));
	toolbar.appendChild(undoButton);

	const redoButton = document.createElement("button");
	redoButton.type = "button";
	redoButton.className = "nn-annotated-image__mode-btn";
	redoButton.appendChild(renderIcon("redo", 18));
	redoButton.title = t("Redo");
	redoButton.setAttribute("aria-label", t("Redo the last undone annotation change"));
	toolbar.appendChild(redoButton);
	addDivider();

	const sizeMenuWrapper = document.createElement("div");
	sizeMenuWrapper.className = "nn-annotated-image__size-menu-wrapper";
	toolbar.appendChild(sizeMenuWrapper);

	const sizeButton = document.createElement("button");
	sizeButton.type = "button";
	sizeButton.className = "nn-annotated-image__mode-btn";
	sizeButton.appendChild(renderIcon("resize", 18));
	sizeButton.title = t("Size");
	sizeButton.setAttribute("aria-label", t("Choose a display size for this image"));
	sizeMenuWrapper.appendChild(sizeButton);

	const sizeMenu = document.createElement("div");
	sizeMenu.className = "nn-annotated-image__size-menu";
	sizeMenuWrapper.appendChild(sizeMenu);

	function closeSizeMenu(): void {
		sizeMenu.style.display = "none";
		sizeButton.classList.remove("is-active");
		document.removeEventListener("click", onDocumentClickForSizeMenu);
	}

	function onDocumentClickForSizeMenu(event: MouseEvent): void {
		if (!sizeMenuWrapper.contains(event.target as Node)) {
			closeSizeMenu();
		}
	}

	sizeButton.addEventListener("click", (event) => {
		event.stopPropagation();
		if (sizeMenu.style.display === "flex") {
			closeSizeMenu();
			return;
		}
		sizeMenu.style.display = "flex";
		sizeButton.classList.add("is-active");
		document.addEventListener("click", onDocumentClickForSizeMenu);
	});

	/** `null` means "display at intrinsicWidth" - see applySize(). */
	function addSizeOption(label: string, resolveWidth: () => number | null): void {
		const option = document.createElement("button");
		option.type = "button";
		option.className = "nn-annotated-image__size-option";
		option.textContent = label;
		option.addEventListener("click", () => {
			closeSizeMenu();
			updateAttrs({ displayWidth: resolveWidth() });
			applySize();
		});
		sizeMenu.appendChild(option);
	}

	addSizeOption(t("Original size"), () => null);
	addSizeOption(t("1/2 size"), () => Math.round((currentAttrs.intrinsicWidth || 300) / 2));
	addSizeOption(t("1/3 size"), () => Math.round((currentAttrs.intrinsicWidth || 300) / 3));
	addSizeOption(t("1/4 size"), () => Math.round((currentAttrs.intrinsicWidth || 300) / 4));

	// stopEvent() below deliberately suppresses ProseMirror's default
	// click-to-select-this-node behavior (see its own docblock), which
	// also removes the implicit "click the image, then press Delete" way
	// of removing it - this button replaces that with an explicit,
	// unambiguous action instead.
	const deleteButton = document.createElement("button");
	deleteButton.type = "button";
	deleteButton.className = "nn-annotated-image__mode-btn nn-annotated-image__mode-btn--danger";
	deleteButton.appendChild(renderIcon("delete", 18));
	deleteButton.title = t("Delete");
	deleteButton.setAttribute("aria-label", t("Delete this image"));
	deleteButton.addEventListener("click", () => {
		const pos = getPos();
		if (typeof pos !== "number") {
			return;
		}
		const chain = (editor as Editor).chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize });
		// See selectTextNear()'s own docblock - without this, deleting one
		// image/attachment sitting directly next to another can leave the
		// OTHER one NodeSelected, or land the cursor somewhere that
		// silently swallows the next keystroke, instead of a normal
		// working text cursor.
		selectTextNear(chain, pos, -1).run();
	});
	toolbar.appendChild(deleteButton);

	const wrapper = document.createElement("div");
	wrapper.className = "nn-annotated-image__wrapper";
	dom.appendChild(wrapper);

	const img = document.createElement("img");
	img.className = "nn-annotated-image__img";
	wrapper.appendChild(img);

	// Fixed at insertion time, never changed afterward - safe to compute
	// once here rather than re-deriving it on every render.
	const imageAspectRatio = aspectRatioOf(currentAttrs.intrinsicWidth, currentAttrs.intrinsicHeight);
	/** Style sizes -> this image's shape sizes, see sizeScaleFor(). */
	const sizeScale = sizeScaleFor(imageAspectRatio);

	const styleBar = new StyleBar((patch) => {
		updateCurrentStyle(patch);
		annotationLayer.applyStyleToSelected(scaleStyleSizes(patch, sizeScale));
		const shown = refreshStyleBar();
		if (restyleOpenTextEdit) {
			restyleOpenTextEdit(scaleStyleSizes(shown, sizeScale));
			focusOpenTextEditor();
		}
	});
	toolbarPanel.appendChild(styleBar.el);

	const annotationLayer = new AnnotationLayer(wrapper, {
		onShapesCommitted: (shapes) => {
			history.record(lastKnownShapes);
			lastKnownShapes = shapes;
			refreshHistoryButtons();
			void saveShapes(shapes);
		},
		editText: (x, y, initial, textStyle) => startTextEdit(x, y, initial, textStyle),
		imageAspectRatio,
		getStyle: () => scaleStyleSizes(currentStyle(), sizeScale),
		onSelectionChange: (shape) => {
			// The image's own resize handle sits in its bottom-right corner,
			// on top of the annotation layer - confirmed via hands-on testing
			// it covered a selected shape's own bottom-right handle there,
			// resizing the whole image instead of the shape. Hidden while a
			// shape is selected.
			wrapper.classList.toggle("nn-shape-selected", shape !== null);
			refreshStyleBar();
		},
	});

	function styleContextOf(type: ToolMode): StyleContext | null {
		switch (type) {
			case "select":
				return null;
			case "rect":
			case "ellipse":
			case "diamond":
				return "box";
			default:
				return type;
		}
	}

	/** Shows the selected shape's own style if a shape is selected,
	 * otherwise the style new shapes of the active tool will get. Returns
	 * the style shown. */
	function refreshStyleBar(): AnnotationStyle {
		const selected = annotationLayer.getSelectedShape();
		const shown = selected ? { ...currentStyle(), ...scaleStyleSizes(styleFromShape(selected), 1 / sizeScale) } : currentStyle();
		const context = selected ? styleContextOf(selected.type) : styleContextOf(mode);
		// The width the style's sizes are relative to - see sizeScaleFor().
		styleBar.render(context, shown, wrapper.getBoundingClientRect().width * sizeScale);
		return shown;
	}

	/** Puts the caret back at the end of the open text editor after the
	 * style bar's custom-color input took focus from it. */
	function focusOpenTextEditor(): void {
		const editorBox = wrapper.querySelector<HTMLElement>(".nn-text-shape-editor");
		if (!editorBox || document.activeElement === editorBox) {
			return;
		}
		editorBox.focus({ preventScroll: true });
		const range = document.createRange();
		range.selectNodeContents(editorBox);
		range.collapse(false);
		const selection = window.getSelection();
		selection?.removeAllRanges();
		selection?.addRange(range);
	}

	function refreshHistoryButtons(): void {
		undoButton.disabled = !history.canUndo();
		redoButton.disabled = !history.canRedo();
	}
	refreshHistoryButtons();

	const resizeHandle = document.createElement("div");
	resizeHandle.className = "nn-annotated-image__resize-handle";
	resizeHandle.title = t("Drag to resize");
	// The node itself is draggable (see the shared schema's `draggable:
	// true`, used for reordering the image within the note) - without this,
	// starting a drag gesture on the resize handle would be hijacked into a
	// native block-reorder drag instead of the pointer-based resize below.
	resizeHandle.setAttribute("draggable", "false");
	resizeHandle.addEventListener("dragstart", (event) => event.preventDefault());
	wrapper.appendChild(resizeHandle);

	resizeHandle.addEventListener("pointerdown", (event) => {
		event.preventDefault();
		event.stopPropagation();
		const startX = event.clientX;
		const startWidth = dom.getBoundingClientRect().width;
		resizeHandle.setPointerCapture(event.pointerId);

		function onMove(moveEvent: PointerEvent): void {
			const width = Math.max(60, Math.round(startWidth + (moveEvent.clientX - startX)));
			dom.style.width = `${width}px`;
		}

		function onUp(upEvent: PointerEvent): void {
			resizeHandle.removeEventListener("pointermove", onMove);
			resizeHandle.removeEventListener("pointerup", onUp);
			const width = Math.max(60, Math.round(startWidth + (upEvent.clientX - startX)));
			updateAttrs({ displayWidth: width });
		}

		resizeHandle.addEventListener("pointermove", onMove);
		resizeHandle.addEventListener("pointerup", onUp, { once: true });
	});

	function applySize(): void {
		dom.style.width = `${currentAttrs.displayWidth ?? (currentAttrs.intrinsicWidth || 300)}px`;
	}

	function setMode(next: ToolMode): void {
		mode = next;
		annotationLayer.setMode(mode);
		refreshStyleBar();
		wrapper.classList.toggle("nn-mode-drawing", mode !== "select");
		for (const button of toolButtonsByMode.values()) {
			button.classList.remove("is-active");
		}
		toolButtonsByMode.get(mode)?.classList.add("is-active");
	}

	undoButton.addEventListener("click", () => undo());
	redoButton.addEventListener("click", () => redo());

	function undo(): void {
		const previous = history.undo(lastKnownShapes);
		if (!previous) {
			return;
		}
		lastKnownShapes = previous;
		annotationLayer.setShapes(previous);
		refreshHistoryButtons();
		void saveShapes(previous);
	}

	function redo(): void {
		const next = history.redo(lastKnownShapes);
		if (!next) {
			return;
		}
		lastKnownShapes = next;
		annotationLayer.setShapes(next);
		refreshHistoryButtons();
		void saveShapes(next);
	}

	/** Keyboard shortcuts while the annotation layer has focus (it's
	 * focused on every pointerdown - see AnnotationLayer's
	 * handlePointerDown()). stopEvent() below keeps ProseMirror out of
	 * these keys entirely; this gives the ones that matter an image-level
	 * meaning instead of the browser's own. */
	function isAnnotationLayerEvent(event: Event): boolean {
		return event.target instanceof Element && event.target.closest(".nn-annotation-layer") !== null;
	}
	wrapper.addEventListener("keydown", (event) => {
		if (event.key === " " && !event.metaKey && !event.ctrlKey && !event.altKey && isAnnotationLayerEvent(event) && !textEditorOpen && isNativeHost()) {
			// Space shows the image full size in QuickLook, like in Finder.
			event.preventDefault();
			if (!event.repeat) {
				void quickLook();
			}
			return;
		}
		if (!isAnnotationLayerEvent(event) || !(event.metaKey || event.ctrlKey) || event.altKey) {
			return;
		}
		const key = event.key.toLowerCase();
		if (key === "a") {
			// Confirmed via hands-on testing that select-all here selected
			// the WHOLE NOTE (invisibly - focus stays on the image), so the
			// next key typed replaced the image, its annotations and all the
			// note's text. There's nothing to select-all on an image.
			event.preventDefault();
		} else if (key === "z") {
			event.preventDefault();
			if (event.shiftKey) {
				redo();
			} else {
				undo();
			}
		} else if (key === "y") {
			event.preventDefault();
			redo();
		}
	});

	/** Hands the image to the native app's QuickLook (see WebAppView.swift).
	 * An uploaded image goes by URL - the app takes it from its asset cache
	 * or the server; one still waiting to upload only exists in this page,
	 * so its bytes go along. Annotations are an overlay, not part of the file,
	 * so QuickLook shows the original image. */
	async function quickLook(): Promise<void> {
		const src = img.currentSrc || img.src;
		if (!src) {
			return;
		}
		if (!src.startsWith("blob:")) {
			postToHost({ type: "quickLook", url: src });
			return;
		}
		try {
			const blob = await (await fetch(src)).blob();
			const extension = blob.type.startsWith("image/") ? blob.type.slice("image/".length).replace("jpeg", "jpg").replace(/\+.*$/, "") : "png";
			const data = await new Promise<string>((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
				reader.onerror = () => reject(reader.error);
				reader.readAsDataURL(blob);
			});
			postToHost({ type: "quickLook", data, filename: `Image.${extension}` });
		} catch {
			// The local copy is gone - nothing to show.
		}
	}

	function updateAttrs(partial: Partial<AnnotatedImageAttrs>): void {
		const pos = getPos();
		if (typeof pos !== "number") {
			return;
		}
		currentAttrs = { ...currentAttrs, ...partial };
		(editor as Editor).view.dispatch((editor as Editor).view.state.tr.setNodeMarkup(pos, undefined, currentAttrs));
	}

	/** Places or edits a text shape's content in place - normal inline
	 * typing directly on the image (like Google Docs/Notion's own image
	 * annotations), not a pin/popover: a real contenteditable box appears
	 * right where you clicked, with a small floating Bold/Italic/Underline/
	 * Strikethrough toolbar above it. Resolves once the box is committed
	 * (blur/click away) with its final sanitized content and measured size
	 * (empty content if the text was cleared), or null if it was cancelled
	 * with Escape (see sanitizeShapeText.ts for why the
	 * content gets sanitized here even though it's re-sanitized again at
	 * every render site regardless).
	 *
	 * document.execCommand is deprecated but still broadly supported, and
	 * is a reasonable, proportionate choice for a small in-place label
	 * editor like this one - a full nested rich-text editor (e.g. a second
	 * Tiptap instance per shape) would be a lot of machinery for four mark
	 * toggles on a short piece of text. */
	function startTextEdit(xFrac: number, yFrac: number, initial: TextEditResult | null, textStyle: AnnotationStyle): Promise<TextEditResult | null> {
		return new Promise((resolve) => {
			// Commit (not just discard) whatever text box might already be
			// open - clicking elsewhere on the image to place a NEW label
			// while still in "text" mode is the normal way to finish the
			// PREVIOUS one (see the click-away/blur commit path below), and
			// would otherwise silently throw away whatever was just typed
			// before it ever got a chance to save.
			commitOpenTextEdit?.();
			textEditorOpen = true;

			const wrapperRect = wrapper.getBoundingClientRect();

			const container = document.createElement("div");
			container.className = "nn-text-shape-editor-container";
			container.style.left = `${xFrac * 100}%`;
			container.style.top = `${yFrac * 100}%`;

			const toolbar = document.createElement("div");
			toolbar.className = "nn-text-shape-editor__toolbar";

			const editorBox = document.createElement("div");
			editorBox.className = "nn-text-shape-editor";
			editorBox.contentEditable = "true";
			// Font size and border width are fractions of the image's own
			// width, like every shape size - converted to real CSS px here
			// since, unlike the SVG-rendered result, this overlay is plain
			// HTML with no ambient viewBox scaling of its own.
			function restyle(next: AnnotationStyle): void {
				applyTextBoxStyle(
					editorBox,
					{
						color: next.color,
						fontFamily: next.fontFamily,
						textAlign: next.textAlign,
						background: next.textBackground,
						backgroundOpacity: next.textBackgroundOpacity,
						borderColor: next.borderColor,
						borderWidth: next.borderWidth,
					},
					next.fontSize * wrapperRect.width,
					wrapperRect.width,
				);
			}
			restyle(textStyle);
			restyleOpenTextEdit = restyle;
			// A new label can grow up to the image's right edge before it
			// wraps - not past it, where it would be clipped.
			editorBox.style.maxWidth = `${Math.max(40, (1 - xFrac) * wrapperRect.width)}px`;
			if (initial) {
				// A real pixel value, not a percentage - .nn-text-shape-
				// editor-container is absolutely positioned with no explicit
				// width of its own (it shrink-wraps its content), so a
				// percentage here has no definite containing block to
				// resolve against and silently falls back to computing
				// against a much narrower box - confirmed via hands-on
				// testing this collapsed a re-edited label to its min-width
				// (40px), wrapping one character per line, and then
				// persisted that wrong size back into the shape on commit.
				editorBox.style.width = `${initial.widthFrac * wrapperRect.width}px`;
				editorBox.style.maxWidth = "none";
				// A box the user has resized taller than its text keeps that
				// height while being edited (and so after it's committed).
				editorBox.style.minHeight = `${initial.heightFrac * wrapperRect.height}px`;
				editorBox.innerHTML = sanitizeShapeText(initial.content);
			}

			const markButtons: { command: string; button: HTMLButtonElement }[] = [];
			function addMarkButton(command: string, label: string, title: string): void {
				const button = document.createElement("button");
				button.type = "button";
				button.className = "nn-toolbar-icon-btn";
				button.innerHTML = label;
				button.title = title;
				button.setAttribute("aria-label", title);
				// mousedown, not click - a click's own focus/blur sequence
				// would collapse the editable box's text selection (and blur
				// it, committing it - see the blur handler below) before
				// execCommand ever got a chance to act on that selection.
				button.addEventListener("mousedown", (event) => {
					event.preventDefault();
					document.execCommand(command);
					editorBox.focus({ preventScroll: true });
					refreshMarkButtonState();
				});
				toolbar.appendChild(button);
				markButtons.push({ command, button });
			}
			addMarkButton("bold", "<strong>B</strong>", t("Bold"));
			addMarkButton("italic", "<em>I</em>", t("Italic"));
			addMarkButton("underline", "<u>U</u>", t("Underline"));
			addMarkButton("strikeThrough", "<s>S</s>", t("Strikethrough"));

			/** queryCommandState() reflects whatever's at the current caret
			 * position/selection - refreshed on every selection change while
			 * this box is focused, not just right after a mark button click,
			 * so moving the caret into already-bold text shows Bold as
			 * active too. */
			function refreshMarkButtonState(): void {
				for (const { command, button } of markButtons) {
					button.classList.toggle("is-active", document.queryCommandState(command));
				}
			}
			function onSelectionChange(): void {
				if (document.activeElement === editorBox) {
					refreshMarkButtonState();
				}
			}
			document.addEventListener("selectionchange", onSelectionChange);

			// A mousedown anywhere in this container that ISN'T directly on
			// editorBox (e.g. the 2-3px gap right at the container's own
			// edge, a box-model artifact of editorBox's padding/line-height,
			// or the toolbar's own background between its buttons) needs
			// preventDefault() too, for the same reason the SVG's own
			// pointerdown handler already needs it: this container sits
			// inside an atom NodeView ProseMirror has marked
			// contenteditable="false", but it isn't itself explicitly
			// editable either, and confirmed via hands-on testing that the
			// BROWSER's own native mousedown handling (not ProseMirror's -
			// stopEvent() below only suppresses THAT) still resolved such a
			// click to the nearest valid caret position, which is OUTSIDE
			// the atom node entirely, landing in the surrounding note and
			// closing this editor without opening a replacement. Excludes
			// editorBox itself, which needs its own normal click-to-
			// reposition-the-caret behavior to keep working.
			container.addEventListener("mousedown", (event) => {
				if (event.target !== editorBox) {
					event.preventDefault();
				}
			});

			container.appendChild(toolbar);
			container.appendChild(editorBox);
			wrapper.appendChild(container);
			suppressNextDomClickCommit = true;
			editorBox.focus({ preventScroll: true });

			// Editing existing content starts with the cursor at the end,
			// not with everything selected (which would make the very next
			// keystroke wipe it) and not collapsed to the very start either.
			const range = document.createRange();
			range.selectNodeContents(editorBox);
			range.collapse(false);
			const selection = window.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
			refreshMarkButtonState();

			let settled = false;
			function finish(result: TextEditResult | null): void {
				if (settled) {
					return;
				}
				settled = true;
				if (commitOpenTextEdit === commit) {
					commitOpenTextEdit = null;
				}
				if (restyleOpenTextEdit === restyle) {
					restyleOpenTextEdit = null;
				}
				textEditorOpen = false;
				document.removeEventListener("selectionchange", onSelectionChange);
				container.remove();
				resolve(result);
			}

			function commit(): void {
				const plainText = editorBox.textContent?.trim() ?? "";
				if (!plainText) {
					finish({ content: "", widthFrac: 0, heightFrac: 0 });
					return;
				}
				const box = editorBox.getBoundingClientRect();
				finish({
					content: sanitizeShapeText(editorBox.innerHTML),
					widthFrac: box.width / wrapperRect.width,
					heightFrac: box.height / wrapperRect.height,
				});
			}
			commitOpenTextEdit = commit;

			editorBox.addEventListener("keydown", (event) => {
				if (event.key === "Escape") {
					event.preventDefault();
					finish(null);
					return;
				}
				// Select-all handled explicitly: confirmed via hands-on testing
				// that the browser's native Cmd/Ctrl+A escaped this nested
				// editable box and selected the WHOLE note (committing this
				// label), so the next keystroke replaced the entire image.
				if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "a") {
					event.preventDefault();
					const range = document.createRange();
					range.selectNodeContents(editorBox);
					const selection = window.getSelection();
					selection?.removeAllRanges();
					selection?.addRange(range);
					return;
				}
				// Enter inserts a normal line break - this is a short label,
				// not a form field with a submit action bound to it.

				// A plain <div contenteditable> nested inside the note's own
				// larger contenteditable root has no real boundary as far as
				// the BROWSER's native caret navigation is concerned -
				// confirmed via hands-on testing that ArrowRight/Down at the
				// end (and ArrowLeft/Up at the start) walked the caret out
				// into the surrounding note and silently committed this box.
				// telling ProseMirror to ignore the keydown (see stopEvent()
				// on this NodeView) only stops PROSEMIRROR's own reaction -
				// it doesn't cancel the key's native default action, which is
				// exactly what actually moves the caret here. Only block the
				// keys that would cross the boundary (comparing against a
				// range spanning this box's entire content), so navigating
				// within a multi-line label still works normally.
				const selection = window.getSelection();
				if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) {
					return;
				}
				const caretRange = selection.getRangeAt(0);

				if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
					// Not compareBoundaryPoints() against a range spanning
					// editorBox's contents: a caret's boundary point sits
					// INSIDE a text node (e.g. (textNode, 5)), while
					// selectNodeContents() expresses editorBox's own end one
					// tree level up (e.g. (editorBox, 1), "after child 0") -
					// these represent the same visual position but compare
					// as UNEQUAL (confirmed via hands-on testing: an "atEnd"
					// check built this way came back false for a caret
					// genuinely at the end), since boundary-point comparison
					// is tree-position-based, not "same visual spot"-based.
					// Instead, directly measure whether any text exists
					// between the caret and each edge - tree-depth-independent.
					const beforeRange = document.createRange();
					beforeRange.selectNodeContents(editorBox);
					beforeRange.setEnd(caretRange.startContainer, caretRange.startOffset);
					const atStart = beforeRange.toString().length === 0;
					const afterRange = document.createRange();
					afterRange.selectNodeContents(editorBox);
					afterRange.setStart(caretRange.endContainer, caretRange.endOffset);
					const atEnd = afterRange.toString().length === 0;
					if ((event.key === "ArrowLeft" && atStart) || (event.key === "ArrowRight" && atEnd)) {
						event.preventDefault();
					}
					return;
				}

				if (event.key === "ArrowUp" || event.key === "ArrowDown") {
					// A text-boundary check (as used for Left/Right above)
					// is wrong here: on a wrapped multi-line label, ArrowUp
					// from the *middle* of the last line must escape to the
					// line above it, not fall through to the note, even
					// though the caret isn't at the very end of all text -
					// confirmed via hands-on testing that using the same
					// atStart/atEnd check let ArrowUp/Down eject from any
					// caret position that wasn't exactly the first/last
					// character. What actually matters for these two keys is
					// which visual LINE the caret is on, found by comparing
					// the caret's own line rect to the overall content's own
					// bounding rect (its top edge is the first line's top,
					// its bottom edge is the last line's bottom - true for
					// any number of wrapped lines). Deliberately not a
					// COLLAPSED range's own getBoundingClientRect() for that
					// overall bound: confirmed via hands-on testing that
					// Chrome can report an all-zero degenerate rect for a
					// collapsed range sitting exactly at a content boundary,
					// which made onLastLine permanently false and let
					// ArrowDown eject from every position. A range spanning
					// the actual (non-empty) content doesn't have that
					// degenerate-rect risk.
					const LINE_TOLERANCE_PX = 4;
					const caretRect = caretRange.getClientRects()[0] ?? caretRange.getBoundingClientRect();
					let onFirstLine = true;
					let onLastLine = true;
					if (editorBox.textContent) {
						const contentRange = document.createRange();
						contentRange.selectNodeContents(editorBox);
						const contentRect = contentRange.getBoundingClientRect();
						onFirstLine = caretRect.top <= contentRect.top + LINE_TOLERANCE_PX;
						onLastLine = caretRect.bottom >= contentRect.bottom - LINE_TOLERANCE_PX;
					}
					if ((event.key === "ArrowUp" && onFirstLine) || (event.key === "ArrowDown" && onLastLine)) {
						event.preventDefault();
					}
				}
			});

			// A mark button's own mousedown already prevents the default
			// focus shift (see addMarkButton above), so a blur that
			// actually reaches here is a genuine "clicked elsewhere" and
			// should commit rather than leave the box open indefinitely -
			// except focus moving into the style bar (only its native
			// custom-color input can take focus; see StyleBar.ts), which
			// is restyling this very box and refocuses it afterwards.
			editorBox.addEventListener("blur", (event) => {
				if (event.relatedTarget instanceof Node && styleBar.el.contains(event.relatedTarget)) {
					return;
				}
				commit();
			});
		});
	}

	// Set right before our OWN updateAttrs({ shapesRef }) call in
	// saveShapes(), consumed exactly once by the render() it synchronously
	// triggers (ProseMirror's view.dispatch() invokes this node view's own
	// update() callback synchronously). Without this, every local shape
	// edit round-tripped through an entirely unnecessary re-fetch of the
	// shapes we just uploaded ourselves - annotationLayer.setShapes() always
	// clears the current selection as part of loading a fresh shapes array
	// (the correct behavior for a genuinely new document), which silently
	// wiped the just-moved shape's selection a moment after
	// AnnotationLayer had correctly restored it, leaving Delete/Backspace
	// to fall through to ProseMirror instead of removing the shape.
	let suppressNextShapesReload = false;

	/** Incremented per save, so only the newest save's upload is ever
	 * pointed to by shapesRef - rapid edits (e.g. clicking through style
	 * swatches) run several uploads at once, and an older one finishing
	 * last must not replace the newer shapes. */
	let latestSaveId = 0;

	async function saveShapes(shapes: AnnotationShape[]): Promise<void> {
		const saveId = ++latestSaveId;
		const blob = new Blob([JSON.stringify({ shapes })], { type: "application/json" });
		for (let attempt = 1; ; attempt++) {
			try {
				const { assetId } = await assetsApi.upload(resolveFileId(fileId), blob, "shapes.json", "shapes");
				if (saveId !== latestSaveId) {
					return;
				}
				suppressNextShapesReload = true;
				updateAttrs({ shapesRef: assetId });
				return;
			} catch (error) {
				// A transient failure (e.g. the note file briefly locked by
				// another write) shouldn't silently drop the edit - retry a
				// few times, unless a newer save has superseded this one.
				if (saveId !== latestSaveId) {
					return;
				}
				if (attempt >= 3) {
					console.error("NextNotes: saving annotations failed", error);
					return;
				}
				await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
			}
		}
	}

	async function loadShapes(shapesRef: string): Promise<void> {
		try {
			const doc = await assetsApi.getShapes(resolveFileId(fileId), shapesRef);
			lastKnownShapes = doc.shapes;
			annotationLayer.setShapes(doc.shapes);
		} catch {
			// A missing/unreadable shapes asset shouldn't block the rest of
			// the note from rendering.
		}
	}

	function render(): void {
		// A file added offline shows from this device until it's uploaded.
		resolveDisplaySrc(currentAttrs.src, (url) => {
			if (img.src !== url) {
				img.src = url;
			}
		});
		wrapper.style.aspectRatio = `${currentAttrs.intrinsicWidth} / ${currentAttrs.intrinsicHeight}`;
		applySize();
		if (currentAttrs.shapesRef && !suppressNextShapesReload) {
			void loadShapes(currentAttrs.shapesRef);
		}
		suppressNextShapesReload = false;
	}

	render();

	/** The annotation toolbar only shows once the image is "selected" this
	 * way - a click anywhere on the node (which bubbles up here from the
	 * toolbar itself too, so it stays visible while it's being used) - and
	 * hides again on a click anywhere else. Deliberately not the same
	 * concept as ProseMirror's own node selection (suppressed entirely via
	 * stopEvent() below) or AnnotationLayer's internal shape selection -
	 * this is purely "is this image's own UI chrome currently visible". */
	let selected = false;
	function setSelected(next: boolean): void {
		if (selected === next) {
			return;
		}
		selected = next;
		dom.classList.toggle("nn-selected", selected);
		if (!selected) {
			annotationLayer.clearSelection();
		}
	}
	// A pointerdown on the annotation layer is preventDefault()-ed (see
	// AnnotationLayer's handlePointerDown()), which also suppresses the
	// "click" event below - confirmed via hands-on testing that clicking a
	// shape on a not-yet-selected image selected the shape but never the
	// image, leaving a shape outline no outside click could clear.
	dom.addEventListener("pointerdown", () => setSelected(true), true);
	dom.addEventListener("click", (event) => {
		setSelected(true);
		if (suppressNextDomClickCommit) {
			suppressNextDomClickCommit = false;
			return;
		}
		// A text editor reopened via double-click (see AnnotationLayer's
		// manual double-click detection) needs to commit on a click
		// anywhere else, not just outside the whole image - confirmed via
		// hands-on testing that a click landing on empty image canvas
		// (rather than fully outside the image) left the box open
		// indefinitely, because AnnotationLayer's own pointerdown handler
		// calls preventDefault() unconditionally, which also suppresses the
		// native blur that would otherwise close it. Excludes clicks
		// inside the editor/its mini-toolbar themselves, which need to
		// keep it open (repositioning the caret, clicking a mark button).
		// Also excludes the style bar, which restyles the open editor
		// rather than finishing it.
		const openEditor = wrapper.querySelector(".nn-text-shape-editor-container");
		if (openEditor && !openEditor.contains(event.target as Node) && !styleBar.el.contains(event.target as Node)) {
			commitOpenTextEdit?.();
		}
	});
	function onDocumentClickForSelection(event: MouseEvent): void {
		if (!dom.contains(event.target as Node)) {
			setSelected(false);
			// Normally the editor's own blur already committed it, but not
			// if focus had moved to the style bar's custom-color input.
			commitOpenTextEdit?.();
		}
	}
	document.addEventListener("click", onDocumentClickForSelection);

	return {
		dom,
		update(updatedNode) {
			if (updatedNode.type.name !== node.type.name) {
				return false;
			}
			currentAttrs = updatedNode.attrs as AnnotatedImageAttrs;
			render();
			return true;
		},
		destroy() {
			document.removeEventListener("click", onDocumentClickForSelection);
			styleBar.destroy();
			annotationLayer.destroy();
		},
		/**
		 * Without this, ProseMirror's default handling of ANY mousedown
		 * inside this atom node (even on a button, even in an empty
		 * toolbar gap) creates a whole-node NodeSelection - invisible,
		 * since no selected-node outline is loaded in this app - and the
		 * very next keystroke typed anywhere in the note then deletes the
		 * image and replaces it with the typed character (ProseMirror's
		 * standard "type over a selected node" behavior). This node view
		 * already provides its own complete interaction model (the
		 * toolbar, drawing gestures, the text shape editor, the explicit
		 * Delete button below), so it never needs ProseMirror's generic
		 * click-to-select-node behavior. Native drag-to-reorder (the
		 * schema's `draggable: true`) is unaffected - dragstart/dragover/
		 * drop are separate event types this doesn't touch.
		 *
		 * Delete/Backspace need the same treatment for a different reason:
		 * keyboard focus sits on whichever toolbar button was clicked last
		 * (a real DOM element inside this node view, itself inside
		 * ProseMirror's own contenteditable root), so a Delete keypress
		 * reaches ProseMirror's own keydown handling first - which runs
		 * its default "delete the selection/join blocks" behavior on the
		 * EDITOR's own selection (e.g. the trailing paragraph, then the
		 * image itself) - before AnnotationLayer's own window-level
		 * keydown listener ever sees it. Telling ProseMirror to ignore
		 * the key here (only while a shape is actually selected) lets it
		 * keep bubbling normally to reach that listener instead, so
		 * Delete removes the SELECTED SHAPE rather than the note's own
		 * document structure.
		 */
		stopEvent(event) {
			if (event.type === "mousedown" || event.type === "pointerdown") {
				return true;
			}
			// While the text shape editor is open, EVERY keydown needs to be
			// ignored by ProseMirror, not just Delete/Backspace: this editor
			// is a plain <div contenteditable> nested inside the note's own
			// ProseMirror-managed contenteditable root, and a nested
			// contenteditable region does NOT stop a keydown from bubbling
			// up to the outer one - confirmed via hands-on testing that
			// Cmd/Ctrl+A, Cmd+B, and Cmd+I typed while focused in this box
			// were instead applied to the WHOLE NOTE (ProseMirror's own
			// selectAll/toggleBold/toggleItalic keymap entries), and
			// ArrowRight at the end of the box's text ejected the caret out
			// into the surrounding document (ProseMirror's own atom-node-
			// boundary arrow-key handling). Once ProseMirror is told to
			// leave a keydown alone entirely, the browser's native
			// contenteditable behavior handles it correctly instead -
			// including its own built-in Cmd+B/Cmd+A shortcuts, which is why
			// no equivalent handling needs to be added to the mark buttons.
			if (event instanceof KeyboardEvent && textEditorOpen) {
				return true;
			}
			// Same idea while the annotation layer itself has focus (after
			// clicking the image or a shape): ProseMirror would otherwise
			// apply its own keymap - select-all, typing over its (invisible)
			// selection, undo of unrelated note text - to the note behind it.
			// See the wrapper's keydown listener for what these keys do here
			// instead; Delete/Backspace reach AnnotationLayer's own handler.
			if (event instanceof KeyboardEvent && isAnnotationLayerEvent(event)) {
				return true;
			}
			if (event instanceof KeyboardEvent && (event.key === "Delete" || event.key === "Backspace") && annotationLayer.hasSelection()) {
				return true;
			}
			return false;
		},
	};
}
