import { Selection, TextSelection } from "@tiptap/pm/state";
import { createEditor, type EditorHandle } from "../editor/createEditor";
import { isFileDrag, uploadFiles } from "../extensions/pasteFiles";
import { h, iconButton } from "../ui/dom";
import { icon } from "../ui/icons";
import { showMenu, type MenuEntry } from "../ui/menu";
import { extractTitleAndPreview, formatLongDate } from "./model";
import { isOnline, onConnectivityChange } from "../offline/connectivity";
import { resolveFileId } from "../offline/outbox";
import { t } from "../i18n";

/** How long to wait for a note to finish its initial Yjs sync before
 * giving up and showing an error - covers a stale/nonexistent deep-link
 * hash, which previously left the UI stuck on "Connecting…" forever with
 * no feedback: createEditor() doesn't throw synchronously for a bad
 * fileId, it just never resolves `synced`. */
const OPEN_NOTE_TIMEOUT_MS = 15_000;

export interface EditorPaneNoteInfo {
	updatedAt: number;
	pinned: boolean;
	/** Notebook name for own notes, owner for shared ones. */
	locationLabel: string;
	own: boolean;
}

export interface EditorPaneCallbacks {
	/** Fires on every document change with the optimistic title/preview;
	 * `local` is false for changes synced in from elsewhere (see createEditor). */
	onEdit(fileId: number, title: string, preview: string, local: boolean): void;
	/** A note finished opening (used to refresh list metadata). */
	onOpened(fileId: number, title: string): void;
	onBack(): void;
	/** Entries for the header's "…" menu and the location chip - owned by
	 * the app, since they act on lists/notebooks this pane knows nothing about. */
	noteMenuEntries(fileId: number): MenuEntry[];
	moveMenuEntries(fileId: number): MenuEntry[];
	onShare(fileId: number): void;
	getNoteInfo(fileId: number): EditorPaneNoteInfo | null;
	/** Files dropped while no note is open - the app turns them into a new note. */
	onFilesDroppedWithoutNote(files: File[]): void;
}

/** The per-extension commands (toggleBold, insertTable, undo, …) come from
 * each extension's own ambient Commands augmentation, which isn't visible to
 * this compilation unit (web/ only depends on @tiptap/core directly). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Chain = any;

/** data-block-type -> the isActive() check that means "this is the
 * current block's style". */
const BLOCK_TYPES = [
	{ id: "title", label: t("Title"), isActive: (e: EditorHandle["editor"]) => e.isActive("heading", { level: 1 }), apply: (c: Chain) => c.setHeading({ level: 1 }) },
	{ id: "heading", label: t("Heading"), isActive: (e: EditorHandle["editor"]) => e.isActive("heading", { level: 2 }), apply: (c: Chain) => c.setHeading({ level: 2 }) },
	{ id: "subheading", label: t("Subheading"), isActive: (e: EditorHandle["editor"]) => e.isActive("heading", { level: 3 }), apply: (c: Chain) => c.setHeading({ level: 3 }) },
	{ id: "body", label: t("Body"), isActive: (e: EditorHandle["editor"]) => e.isActive("paragraph") && !e.isActive("bulletList") && !e.isActive("orderedList") && !e.isActive("blockquote"), apply: (c: Chain) => c.setParagraph() },
	{ id: "code", label: t("Monospaced"), isActive: (e: EditorHandle["editor"]) => e.isActive("codeBlock"), apply: (c: Chain) => c.toggleCodeBlock() },
] as const;

export class EditorPane {
	readonly element: HTMLElement;
	private handle: EditorHandle | null = null;
	private activeFileId: number | null = null;

	private readonly toolbar: HTMLElement;
	private readonly formatGroup: HTMLElement;
	private readonly tableGroup: HTMLElement;
	private readonly readonlyBanner: HTMLElement;
	private readonly presence: HTMLElement;
	private readonly locationChip: HTMLButtonElement;
	private readonly pinIndicator: HTMLElement;
	private readonly dateLine: HTMLElement;
	private readonly body: HTMLElement;
	private readonly editorMount: HTMLElement;
	private readonly emptyState: HTMLElement;
	private readonly emptyTitle: HTMLElement;
	private readonly emptyText: HTMLElement;
	private readonly loadingState: HTMLElement;
	private readonly markButtons: HTMLButtonElement[] = [];
	private readonly undoButton: HTMLButtonElement;
	private readonly redoButton: HTMLButtonElement;
	private readonly styleButton: HTMLButtonElement;
	private readonly imageInput: HTMLInputElement;
	private readonly attachmentInput: HTMLInputElement;

	constructor(private readonly callbacks: EditorPaneCallbacks) {
		const back = iconButton("back", t("Back to notes"), "nn-editor-back");
		back.addEventListener("click", () => callbacks.onBack());

		this.styleButton = h("button", {
			type: "button",
			class: "nn-icon-btn nn-style-menu-btn",
			title: t("Text style"),
			"aria-label": t("Text style"),
			"aria-haspopup": "menu",
			"aria-expanded": "false",
		});
		this.styleButton.append(icon("textStyle"), icon("chevronDown", 16));
		this.styleButton.addEventListener("click", () => showMenu(this.styleButton, () => this.styleMenuEntries(), { align: "start" }));

		const mark = (cmd: string, name: Parameters<typeof iconButton>[0], label: string, run: (c: Chain) => Chain) => {
			const button = iconButton(name, label, "nn-toolbar-btn");
			button.dataset.cmd = cmd;
			button.addEventListener("click", () => this.run(run));
			this.markButtons.push(button);
			return button;
		};

		this.imageInput = h("input", { type: "file", accept: "image/*", hidden: true, class: "nn-image-input" });
		this.attachmentInput = h("input", { type: "file", hidden: true, class: "nn-attachment-input" });
		const insertImage = iconButton("image", t("Insert image"), "nn-insert-image");
		insertImage.addEventListener("click", () => this.imageInput.click());
		const insertAttachment = iconButton("paperclip", t("Attach a file"), "nn-insert-attachment");
		insertAttachment.addEventListener("click", () => this.attachmentInput.click());
		const insertTable = iconButton("table", t("Insert table"), "nn-insert-table");
		insertTable.addEventListener("click", () => this.run((c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true })));
		const undo = iconButton("undo", t("Undo (Ctrl+Z)"), "nn-undo");
		undo.addEventListener("click", () => this.run((c) => c.undo()));
		const redo = iconButton("redo", t("Redo (Ctrl+Shift+Z)"), "nn-redo");
		redo.addEventListener("click", () => this.run((c) => c.redo()));
		this.undoButton = undo;
		this.redoButton = redo;

		const tableButton = (name: Parameters<typeof iconButton>[0], label: string, cls: string, run: (c: Chain) => Chain) => {
			const button = iconButton(name, label, cls);
			button.addEventListener("click", () => this.run(run));
			return button;
		};
		this.tableGroup = h(
			"div",
			{ class: "nn-toolbar__group nn-table-controls", hidden: true, role: "group", "aria-label": t("Table") },
			tableButton("tableAddRow", t("Add row below"), "nn-table-add-row", (c) => c.addRowAfter()),
			tableButton("tableAddColumn", t("Add column after"), "nn-table-add-col", (c) => c.addColumnAfter()),
			tableButton("tableDeleteRow", t("Delete row"), "nn-table-delete-row", (c) => c.deleteRow()),
			tableButton("tableDeleteColumn", t("Delete column"), "nn-table-delete-col", (c) => c.deleteColumn()),
			tableButton("tableDelete", t("Delete table"), "nn-table-delete nn-icon-btn--danger", (c) => c.deleteTable()),
		);

		this.formatGroup = h(
			"div",
			{ class: "nn-toolbar__format" },
			h("div", { class: "nn-toolbar__group", role: "group", "aria-label": t("Text style") }, this.styleButton),
			h("div", { class: "nn-toolbar__group nn-toolbar__group--marks", role: "group", "aria-label": t("Text formatting") },
				mark("bold", "bold", t("Bold (Ctrl+B)"), (c) => c.toggleBold()),
				mark("italic", "italic", t("Italic (Ctrl+I)"), (c) => c.toggleItalic()),
				mark("underline", "underline", t("Underline (Ctrl+U)"), (c) => c.toggleUnderline()),
				mark("strike", "strike", t("Strikethrough"), (c) => c.toggleStrike()),
			),
			h("div", { class: "nn-toolbar__group", role: "group", "aria-label": t("Checklist") }, mark("taskList", "checklist", t("Checklist"), (c) => c.toggleTaskList())),
			h("div", { class: "nn-toolbar__group nn-toolbar__group--lists", role: "group", "aria-label": t("Lists") },
				mark("bulletList", "bulletList", t("Bulleted list"), (c) => c.toggleBulletList()),
				mark("orderedList", "orderedList", t("Numbered list"), (c) => c.toggleOrderedList()),
			),
			h("div", { class: "nn-toolbar__group", role: "group", "aria-label": t("Insert") }, insertImage, insertAttachment, insertTable),
			this.tableGroup,
			h("div", { class: "nn-toolbar__group nn-toolbar__group--history", role: "group", "aria-label": t("History") }, undo, redo),
			this.imageInput,
			this.attachmentInput,
		);

		// Keep the editor's focus and selection when a toolbar button is
		// pressed - otherwise the button takes focus on mousedown and the
		// command runs against a blurred editor (and the next keystroke
		// lands nowhere). File inputs are excluded so their click still works.
		this.formatGroup.addEventListener("mousedown", (event) => {
			if ((event.target as HTMLElement).closest("button")) {
				event.preventDefault();
			}
		});

		this.readonlyBanner = h("span", { class: "nn-readonly-banner", hidden: true }, icon("readOnly", 16), h("span", { text: t("View only") }));
		this.presence = h("div", { class: "nn-presence", "aria-label": t("Also editing") });

		const share = iconButton("share", t("Share"), "nn-share-note");
		share.addEventListener("click", () => this.activeFileId !== null && callbacks.onShare(this.activeFileId));
		const more = iconButton("more", t("Note actions"), "nn-note-actions-btn");
		more.setAttribute("aria-haspopup", "menu");
		more.addEventListener("click", () => this.activeFileId !== null && showMenu(more, () => callbacks.noteMenuEntries(this.activeFileId!)));

		this.toolbar = h(
			"header",
			{ class: "nn-editor-toolbar", hidden: true },
			back,
			this.formatGroup,
			h("div", { class: "nn-toolbar__spacer" }),
			this.presence,
			this.readonlyBanner,
			share,
			more,
		);

		this.locationChip = h("button", { type: "button", class: "nn-location-chip", "aria-haspopup": "menu" });
		this.locationChip.addEventListener("click", () => {
			if (this.activeFileId !== null && this.callbacks.getNoteInfo(this.activeFileId)?.own) {
				showMenu(this.locationChip, () => callbacks.moveMenuEntries(this.activeFileId!), { align: "start" });
			}
		});
		this.pinIndicator = h("span", { class: "nn-pin-indicator", hidden: true, title: t("Pinned") }, icon("pin", 16));
		this.dateLine = h("div", { class: "nn-note-meta" }, h("span", { class: "nn-note-meta__date" }), this.pinIndicator, this.locationChip);
		this.editorMount = h("div", { class: "nn-editor-mount" });
		this.body = h("div", { class: "nn-editor-body", hidden: true }, h("div", { class: "nn-editor-column" }, this.dateLine, this.editorMount));

		this.emptyTitle = h("h2", { class: "nn-empty-content__title", text: t("No note selected") });
		this.emptyText = h("p", { class: "nn-empty-content__text", text: t("Pick a note from the list, or create a new one.") });
		this.emptyState = h("div", { class: "nn-editor-empty nn-empty-content" }, h("div", { class: "nn-empty-content__icon" }, icon("note", 64)), this.emptyTitle, this.emptyText);
		this.loadingState = h("div", { class: "nn-editor-loading", hidden: true, role: "status" }, h("span", { class: "nn-spinner", "aria-hidden": "true" }), h("span", { text: t("Opening note…") }));

		this.element = h("main", { class: "nn-editor-pane" }, this.toolbar, this.body, this.emptyState, this.loadingState);

		this.imageInput.addEventListener("change", () => {
			const file = this.imageInput.files?.[0];
			this.imageInput.value = "";
			if (file && this.handle && this.activeFileId !== null) {
				// Same path as paste/drop: placeholder while uploading, kept on
				// this device and uploaded later when offline.
				uploadFiles(this.handle.editor, this.activeFileId, [file], this.handle.editor.state.selection.to);
			}
		});
		this.attachmentInput.addEventListener("change", () => {
			const file = this.attachmentInput.files?.[0];
			this.attachmentInput.value = "";
			if (file && this.handle && this.activeFileId !== null) {
				uploadFiles(this.handle.editor, this.activeFileId, [file], this.handle.editor.state.selection.to, { asAttachments: true });
			}
		});

		this.setupFileDrop();

		// Capture phase, so this runs before ProseMirror's own mousedown
		// handling on the text - see placeCaretForClickInEmptySpace().
		this.body.addEventListener("mousedown", (event) => this.placeCaretForClickInEmptySpace(event), true);
	}

	/**
	 * Clicks in the blank space around the text should put the caret
	 * somewhere sensible, like any notes app - ProseMirror only handles
	 * clicks that land on (or right next to) text, and after an image or
	 * attachment there's no text position for it to find at all:
	 * - below the last block: at the end of the note; if the note ends in
	 *   something you can't type into (image, attachment, table, code
	 *   block, quote), a new empty line is added after it first;
	 * - in the margins beside a line: on that line.
	 */
	private placeCaretForClickInEmptySpace(event: MouseEvent): void {
		const editor = this.handle?.editor;
		if (!editor || !editor.isEditable || event.button !== 0 || event.detail > 1 || event.shiftKey) {
			return;
		}
		const target = event.target as HTMLElement;
		// The header line (date, notebook chip) keeps its own behaviour, and
		// so does anything inside an image or attachment - an image's
		// annotation popovers can reach below the end of the note.
		if (target.closest(".nn-note-meta, .nn-annotated-image, .nn-file-attachment")) {
			return;
		}
		const view = editor.view;
		const lastBlock = view.dom.lastElementChild;
		const contentBottom = lastBlock ? lastBlock.getBoundingClientRect().bottom : view.dom.getBoundingClientRect().top;

		if (event.clientY > contentBottom) {
			event.preventDefault();
			event.stopPropagation();
			this.focusAtEndForTyping();
			return;
		}

		// Level with the content but outside the text column.
		const textRect = view.dom.getBoundingClientRect();
		if (!view.dom.contains(target) && (event.clientX < textRect.left || event.clientX > textRect.right)) {
			const left = Math.min(Math.max(event.clientX, textRect.left + 1), textRect.right - 1);
			const hit = view.posAtCoords({ left, top: event.clientY });
			if (hit) {
				event.preventDefault();
				event.stopPropagation();
				this.placeCaret(TextSelection.near(editor.state.doc.resolve(hit.pos)));
			}
		}
	}

	/** Puts the caret at the very end of the note, on a line that can be typed in. */
	private focusAtEndForTyping(): void {
		const editor = this.handle?.editor;
		if (!editor) {
			return;
		}
		const last = editor.state.doc.lastChild;
		const typeable = last && (last.isTextblock || last.type.name === "bulletList" || last.type.name === "orderedList" || last.type.name === "taskList") && last.type.name !== "codeBlock";
		if (typeable) {
			this.placeCaret(Selection.atEnd(editor.state.doc));
			return;
		}
		const end = editor.state.doc.content.size;
		const tr = editor.state.tr.insert(end, editor.schema.nodes.paragraph.create());
		this.placeCaret(TextSelection.create(tr.doc, end + 1), tr);
	}

	/** Sets the selection and focuses the editor *synchronously* - Tiptap's
	 * focus() command defers the actual focus to the next animation frame,
	 * so keys typed right after a click could land outside the editor. */
	private placeCaret(selection: Selection, tr = this.handle!.editor.state.tr): void {
		const view = this.handle!.editor.view;
		view.dispatch(tr.setSelection(selection).scrollIntoView());
		view.focus();
	}

	/** The whole pane is a drop target for files from the desktop, not just
	 * the text itself: drops in the margins or below the note land at the
	 * nearest spot in it (ProseMirror's own drop handling - see
	 * pasteFiles.ts - still covers drops right on the text, with its drop
	 * cursor showing where). With no note open, dropped files become a new note. */
	private setupFileDrop(): void {
		let depth = 0;
		const setActive = (active: boolean) => this.element.classList.toggle("nn-editor-pane--drop-target", active);
		const canWrite = () => this.handle !== null && this.handle.editor.isEditable;

		this.element.addEventListener("dragenter", (event) => {
			if (!isFileDrag(event)) {
				return;
			}
			depth += 1;
			setActive(canWrite() || this.activeFileId === null);
		});
		this.element.addEventListener("dragleave", (event) => {
			if (!isFileDrag(event)) {
				return;
			}
			depth = Math.max(0, depth - 1);
			if (depth === 0) {
				setActive(false);
			}
		});
		this.element.addEventListener("dragover", (event) => {
			if (!isFileDrag(event) || !event.dataTransfer) {
				return;
			}
			event.preventDefault();
			const accepts = canWrite() || this.activeFileId === null;
			event.dataTransfer.dropEffect = accepts ? "copy" : "none";
		});
		this.element.addEventListener("drop", (event) => {
			depth = 0;
			setActive(false);
			if (!isFileDrag(event)) {
				return;
			}
			const files = Array.from(event.dataTransfer?.files ?? []);
			// Already handled by the editor itself (a drop right on the text).
			if (event.defaultPrevented || files.length === 0) {
				event.preventDefault();
				return;
			}
			event.preventDefault();
			if (this.activeFileId === null) {
				this.callbacks.onFilesDroppedWithoutNote(files);
				return;
			}
			if (!this.handle || !canWrite()) {
				return;
			}
			uploadFiles(this.handle.editor, this.activeFileId, files, this.dropPosition(event.clientX, event.clientY));
		});
		// A drag cancelled with Esc or ending outside the window never
		// sends a dragleave for every dragenter.
		window.addEventListener("dragend", () => {
			depth = 0;
			setActive(false);
		});
	}

	/** Maps a drop in the pane's margins onto the note: level with the text
	 * -> that line, below the text -> the end, above it -> after the title. */
	private dropPosition(clientX: number, clientY: number): number {
		const editor = this.handle!.editor;
		const { doc } = editor.state;
		const rect = editor.view.dom.getBoundingClientRect();
		if (clientY >= rect.bottom - 4) {
			return doc.content.size;
		}
		if (clientY <= rect.top) {
			return doc.firstChild ? doc.firstChild.nodeSize : 0;
		}
		const left = Math.min(Math.max(clientX, rect.left + 1), rect.right - 1);
		return editor.view.posAtCoords({ left, top: clientY })?.pos ?? doc.content.size;
	}

	/** Uploads files into the open note at its end - used for a note the app
	 * just created from dropped files. */
	addFilesAtEnd(files: File[]): void {
		if (this.handle && this.activeFileId !== null) {
			uploadFiles(this.handle.editor, this.activeFileId, files, this.handle.editor.state.doc.content.size);
		}
	}

	get fileId(): number | null {
		return this.activeFileId;
	}

	get editor(): EditorHandle["editor"] | null {
		return this.handle?.editor ?? null;
	}

	/** Chains a command on the focused editor. */
	private run(build: (chain: Chain) => Chain): void {
		if (!this.handle) {
			return;
		}
		build(this.handle.editor.chain().focus() as Chain).run();
	}

	private styleMenuEntries(): MenuEntry[] {
		const editor = this.handle?.editor;
		if (!editor) {
			return [];
		}
		const blocks: MenuEntry[] = BLOCK_TYPES.map((type) => ({
			label: type.label,
			checked: type.isActive(editor),
			onSelect: () => this.run(type.apply),
		}));
		// The marks duplicate the toolbar's own B/I/U/S buttons on purpose -
		// those fold away on narrow panes (see the container queries in
		// app.css), and this menu is then the way to reach them.
		const marks: MenuEntry[] = [
			{ label: t("Bold"), icon: "bold", checked: editor.isActive("bold"), onSelect: () => this.run((c) => c.toggleBold()) },
			{ label: t("Italic"), icon: "italic", checked: editor.isActive("italic"), onSelect: () => this.run((c) => c.toggleItalic()) },
			{ label: t("Underline"), icon: "underline", checked: editor.isActive("underline"), onSelect: () => this.run((c) => c.toggleUnderline()) },
			{ label: t("Strikethrough"), icon: "strike", checked: editor.isActive("strike"), onSelect: () => this.run((c) => c.toggleStrike()) },
		];
		const history: MenuEntry[] = [
			{ label: t("Undo"), icon: "undo", onSelect: () => this.run((c) => c.undo()) },
			{ label: t("Redo"), icon: "redo", onSelect: () => this.run((c) => c.redo()) },
		];
		return [
			...blocks,
			"separator",
			...marks,
			"separator",
			{ label: t("Bulleted list"), icon: "bulletList", checked: editor.isActive("bulletList"), onSelect: () => this.run((c) => c.toggleBulletList()) },
			{ label: t("Numbered list"), icon: "orderedList", checked: editor.isActive("orderedList"), onSelect: () => this.run((c) => c.toggleOrderedList()) },
			{ label: t("Checklist"), icon: "checklist", checked: editor.isActive("taskList"), onSelect: () => this.run((c) => c.toggleTaskList()) },
			{ label: t("Block quote"), icon: "quote", checked: editor.isActive("blockquote"), onSelect: () => this.run((c) => c.toggleBlockquote()) },
			// Undo/redo fold out of the toolbar first on narrow panes, and
			// touch devices have no Ctrl+Z - so they're reachable here too.
			"separator",
			...history,
		];
	}

	private refreshToolbarState(): void {
		const editor = this.handle?.editor;
		if (!editor) {
			return;
		}
		for (const button of this.markButtons) {
			const active = editor.isActive(button.dataset.cmd!);
			button.classList.toggle("is-active", active);
			button.setAttribute("aria-pressed", String(active));
		}
		// The row/column/table-delete actions only make sense with the
		// cursor inside a table.
		this.tableGroup.hidden = !editor.isActive("table");
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const can = editor.can() as any;
		this.undoButton.disabled = !can.undo?.();
		this.redoButton.disabled = !can.redo?.();
	}

	/** Re-reads pin/date/location from the app - called after list refreshes. */
	refreshMeta(): void {
		if (this.activeFileId === null) {
			return;
		}
		const info = this.callbacks.getNoteInfo(this.activeFileId);
		if (!info) {
			return;
		}
		this.dateLine.querySelector(".nn-note-meta__date")!.textContent = formatLongDate(info.updatedAt);
		this.pinIndicator.hidden = !info.pinned;
		const chipParts: Node[] = [icon(info.own ? "folder" : "shared", 16), h("span", { text: info.locationLabel })];
		if (info.own) {
			chipParts.push(icon("chevronDown", 16));
		}
		this.locationChip.replaceChildren(...chipParts);
		this.locationChip.disabled = !info.own;
		this.locationChip.title = info.own ? t("Move to another notebook") : info.locationLabel;
	}

	/** Offline, and this device has no copy of the note yet. Unlike
	 * showOpenError() this keeps the session - the note opens by itself
	 * once the connection is back. */
	private showUnavailableOffline(): void {
		this.loadingState.hidden = true;
		this.emptyTitle.textContent = t("Not available offline yet");
		this.emptyText.textContent = t("This note hasn't been downloaded to this device. It will open as soon as you're back online.");
		this.emptyState.querySelector(".nn-empty-content__icon")!.replaceChildren(icon("cloudOff", 64));
		this.emptyState.hidden = false;
	}

	/** Shows the "couldn't be opened" state for a note without trying to connect. */
	showNotFound(fileId: number): void {
		this.handle?.destroy();
		this.handle = null;
		this.activeFileId = fileId;
		this.showOpenError(fileId);
	}

	async open(fileId: number): Promise<void> {
		this.handle?.destroy();
		this.handle = null;
		this.activeFileId = fileId;

		this.emptyState.hidden = true;
		this.toolbar.hidden = true;
		this.body.hidden = true;
		this.loadingState.hidden = false;
		this.element.classList.add("nn-editor-pane--has-note");

		let handle: EditorHandle;
		try {
			handle = createEditor(this.editorMount, {
				fileId,
				onUpdate: (json, local) => {
					const { title, preview } = extractTitleAndPreview(json);
					this.callbacks.onEdit(resolveFileId(fileId), title, preview, local);
				},
			});
		} catch {
			this.showOpenError(fileId);
			return;
		}
		this.handle = handle;
		handle.editor.on("selectionUpdate", () => this.refreshToolbarState());
		handle.editor.on("transaction", () => this.refreshToolbarState());
		handle.session.onPermissionChange(() => this.applyPermission(resolveFileId(fileId)));
		this.watchPresence(handle);

		// Show the note as soon as there's content - the offline copy on this
		// device, or the server's state. Offline with no copy yet: say so,
		// and keep waiting - it opens by itself once back online.
		const timer = setTimeout(
			() => {
				if (fileId !== this.activeFileId || this.handle !== handle || !this.body.hidden) {
					return;
				}
				if (isOnline()) {
					this.showOpenError(fileId);
				} else {
					this.showUnavailableOffline();
				}
			},
			isOnline() ? OPEN_NOTE_TIMEOUT_MS : 1200,
		);
		const stopWatching = onConnectivityChange((online) => {
			if (!online && this.handle === handle && this.body.hidden) {
				this.showUnavailableOffline();
			}
		});
		const outcome = await handle.ready.catch((): "error" => "error");
		clearTimeout(timer);
		stopWatching();

		if (fileId !== this.activeFileId || this.handle !== handle) {
			// A different note was opened while we were waiting.
			return;
		}
		if (outcome === "error") {
			this.showOpenError(fileId);
			return;
		}

		this.emptyState.hidden = true;
		this.loadingState.hidden = true;
		this.toolbar.hidden = false;
		this.body.hidden = false;
		this.applyPermission(fileId);
		this.refreshMeta();
		this.refreshToolbarState();
		this.body.scrollTop = 0;

		const { title } = extractTitleAndPreview(handle.editor.getJSON());
		this.callbacks.onOpened(fileId, title);
	}

	/** Shows who else has this note open, from the collaboration-cursor
	 * awareness state each client already publishes. */
	private watchPresence(handle: EditorHandle): void {
		const awareness = handle.session.provider?.awareness;
		if (!awareness) {
			return;
		}
		const render = () => {
			if (this.handle !== handle) {
				return;
			}
			this.presence.replaceChildren();
			const seen = new Set<string>();
			for (const [clientId, state] of awareness.getStates()) {
				const user = (state as { user?: { name?: string; color?: string } }).user;
				if (clientId === awareness.clientID || !user?.name || seen.has(user.name)) {
					continue;
				}
				seen.add(user.name);
				const initials = user.name
					.split(/\s+/)
					.map((part) => part[0])
					.join("")
					.slice(0, 2)
					.toUpperCase();
				const avatar = h("span", { class: "nn-avatar", title: t("{name} is editing", { name: user.name }), text: initials });
				avatar.style.backgroundColor = user.color ?? "var(--color-primary-element)";
				this.presence.appendChild(avatar);
			}
		};
		awareness.on("change", render);
		render();
	}

	private applyPermission(fileId: number): void {
		if (!this.handle || this.activeFileId !== fileId) {
			return;
		}
		const canWrite = this.handle.session.getPermission() === "write";
		this.formatGroup.hidden = !canWrite;
		this.readonlyBanner.hidden = canWrite;
	}

	/** A note that couldn't be opened - most commonly a stale/invalid
	 * #note-{fileId} hash (deleted note, typo'd URL, or one you no longer
	 * have access to). Also called directly by the app when the id isn't
	 * in any of the user's lists, rather than waiting for the sync timeout. */
	showOpenError(fileId: number): void {
		if (this.activeFileId !== fileId) {
			return;
		}
		this.element.classList.add("nn-editor-pane--has-note");
		this.handle?.destroy();
		this.handle = null;
		this.loadingState.hidden = true;
		this.toolbar.hidden = true;
		this.body.hidden = true;
		this.emptyTitle.textContent = t("This note couldn't be opened");
		this.emptyText.textContent = t("It may have been deleted, or you may no longer have access to it.");
		this.emptyState.querySelector(".nn-empty-content__icon")!.replaceChildren(icon("alert", 64));
		this.emptyState.hidden = false;
	}

	/**
	 * The open note, created offline, now exists on the server as `fileId`.
	 * It stays open as it is - reopening would drop the caret and, on
	 * phones, the keyboard - and syncs there from now on.
	 */
	async promote(tempId: number, fileId: number): Promise<boolean> {
		const handle = this.handle;
		if (!handle || this.activeFileId !== tempId) {
			return false;
		}
		this.activeFileId = fileId;
		await handle.session.promote(fileId);
		this.watchPresence(handle);
		return true;
	}

	/** Tears down whatever note is open and shows the empty state. */
	reset(): void {
		this.handle?.destroy();
		this.handle = null;
		this.activeFileId = null;
		this.element.classList.remove("nn-editor-pane--has-note");
		this.toolbar.hidden = true;
		this.body.hidden = true;
		this.loadingState.hidden = true;
		this.emptyTitle.textContent = t("No note selected");
		this.emptyText.textContent = t("Pick a note from the list, or create a new one.");
		this.emptyState.querySelector(".nn-empty-content__icon")!.replaceChildren(icon("note", 64));
		this.emptyState.hidden = false;
	}

	/** Selects the note's first line (its title, Apple-Notes-style - there's
	 * no separate title field) so the user can immediately type a replacement. */
	selectTitle(): void {
		const editor = this.handle?.editor;
		const firstNode = editor?.state.doc.firstChild;
		if (!editor || !firstNode) {
			return;
		}
		editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1, 1 + firstNode.content.size)));
		editor.view.focus();
	}

	focusEnd(): void {
		this.focusAtEndForTyping();
	}
}
