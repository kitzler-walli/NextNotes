import { notesApi } from "../api/notesApi";
import { notebooksApi, type Notebook } from "../api/notebooksApi";
import { loadSettings, saveSettings, type Settings } from "../settings";
import { confirmDialog } from "../ui/dialog";
import { h, iconButton } from "../ui/dom";
import { icon, type IconName } from "../ui/icons";
import { showMenu, type MenuEntry } from "../ui/menu";
import { showToast } from "../ui/toast";
import { isFileDrag, uploadFailureMessage } from "../extensions/pasteFiles";
import { isDemoHost, isNativeHost, openExternal, postToHost, serverPageUrl } from "../host";
import { reportDemoSummary } from "../demo";
import * as Y from "yjs";
import { yDocToProsemirrorJSON } from "y-prosemirror";
import { YJS_CONTENT_FIELD } from "@nextnotes/shared";
import { localDb } from "../offline/db";
import { isNetworkError, isOnline, NetworkError, onConnectivityChange } from "../offline/connectivity";
import { deletePendingAsset, PENDING_PREFIX, pendingBlob } from "../offline/pendingAssets";
import { assetsApi, UploadTooLargeError } from "../api/assetsApi";
import { canInstallApp, installApp } from "../pwa";
import { assetUrlsInUpdate, bytesToBase64, deleteLocalCopy, unsyncedNoteIds, getNoteMeta, mergeIntoLocalCopy, readLocalCopy, base64ToBytes, updateNoteMeta } from "../offline/docs";
import { newTempFileId, notePromoted, outbox, type OutboxOp } from "../offline/outbox";
import { openNoteCollabSession } from "../collab/provider";
import { EditorPane } from "./editorPane";
import "./app.css";
import {
	DEFAULT_NOTEBOOK_PATH,
	formatListDate,
	groupNotes,
	isSameCollection,
	isWithinNotebook,
	matchesQuery,
	notebookName,
	notebookTrail,
	notebookTree,
	parentNotebookPath,
	rebaseNotebookPath,
	sharedToListNote,
	toListNote,
	type Collection,
	type ListNote,
} from "./model";
import { t, n } from "../i18n";

const LIST_WIDTH_STORAGE_KEY = "nextnotes.listWidth";
const COLLECTION_STORAGE_KEY = "nextnotes.collection";
const COLLAPSED_NOTEBOOKS_STORAGE_KEY = "nextnotes.collapsedNotebooks";
const LIST_MIN_WIDTH = 240;
const LIST_MAX_WIDTH = 520;
/** How long "New note" waits for the server before creating the note locally. */
const CREATE_NOTE_PATIENCE_MS = 3_000;
/** How often to check whether the server is reachable again while offline. */
const RECONNECT_PROBE_MS = 30_000;
/** Custom MIME type for dragging a note row onto a notebook, so drop
 * targets can tell it apart from stray text/file drags. */
const NOTE_DRAG_MIME_TYPE = "application/x-nextnotes-file-id";
/** Same for dragging a notebook onto another one (nests it there). */
const NOTEBOOK_DRAG_MIME_TYPE = "application/x-nextnotes-notebook-path";

function noteHash(fileId: number): string {
	return `#note-${fileId}`;
}

/** Notebooks are folders - a "/" in a name would be a path, not a name
 * (nesting goes through "New notebook inside" instead). */
function notebookNameError(name: string): string | null {
	if (/[\\/]/.test(name)) {
		return t("Notebook names can't contain / or \\.");
	}
	if (name === "." || name === "..") {
		return t("That name isn't allowed.");
	}
	return null;
}

function loadCollection(): Collection {
	try {
		const parsed = JSON.parse(localStorage.getItem(COLLECTION_STORAGE_KEY) ?? "null") as Collection | null;
		if (parsed && (parsed.kind === "all" || parsed.kind === "shared" || (parsed.kind === "notebook" && typeof parsed.path === "string"))) {
			return parsed;
		}
	} catch {
		// fall through to the default
	}
	return { kind: "all" };
}

/** Collapsed notebooks in the sidebar tree - per device, like the list width. */
function loadCollapsedNotebooks(): Set<string> {
	try {
		const parsed = JSON.parse(localStorage.getItem(COLLAPSED_NOTEBOOKS_STORAGE_KEY) ?? "[]") as unknown;
		return new Set(Array.isArray(parsed) ? parsed.filter((path): path is string => typeof path === "string") : []);
	} catch {
		return new Set();
	}
}

/**
 * The three-column NextNotes shell - navigation (collections/notebooks),
 * note list, editor - following the layout Nextcloud's own Notes and Mail
 * apps use (and Apple Notes/Evernote on desktop). It collapses to a
 * drawer + list on tablets, and to a single list -> note drill-down on
 * phones. Framework-free on purpose: this bundle is also what the native
 * app shells' WebViews will load (see webpack.config.js).
 */
/** What a queued offline change did, for the message when it can't be applied. */
function outboxChangeName(kind: OutboxOp["kind"]): string {
	switch (kind) {
		case "createNote":
			return t("create note");
		case "moveNote":
			return t("move note");
		case "pinNote":
			return t("pin note");
		case "deleteNote":
			return t("delete note");
		case "createNotebook":
			return t("create notebook");
		case "renameNotebook":
			return t("rename notebook");
		case "moveNotebook":
			return t("move notebook");
		case "deleteNotebook":
			return t("delete notebook");
		case "uploadAsset":
			return t("upload asset");
	}
}

export class App {
	private notes: ListNote[] = [];
	private shared: ListNote[] = [];
	private notebooks: Notebook[] = [{ name: "Notes", path: DEFAULT_NOTEBOOK_PATH, parent: null }];
	private collapsedNotebooks = loadCollapsedNotebooks();
	/** Where "New notebook" creates the next notebook (see openNewNotebookForm). */
	private newNotebookParent = DEFAULT_NOTEBOOK_PATH;
	private collection: Collection = loadCollection();
	private query = "";
	private settings: Settings = loadSettings();
	private loaded = false;
	/** Notes created in this session that haven't been typed into yet -
	 * discarded when the user moves on (Apple Notes doesn't keep empty
	 * notes around either). */
	private readonly freshlyCreated = new Set<number>();
	/** Notes deleted from this client - a list refresh already in flight
	 * when the delete happened would otherwise bring them back. */
	private readonly removed = new Set<number>();
	private arrowOpenTimer: ReturnType<typeof setTimeout> | undefined;
	/** Changes waiting in the outbox (for the offline indicator). */
	private pendingCount = 0;
	private flushing = false;
	private precaching = false;
	private readonly offlineIndicator: HTMLElement;

	private readonly root: HTMLElement;
	private readonly navList: HTMLElement;
	private readonly notebookList: HTMLElement;
	private readonly newNotebookForm: HTMLFormElement;
	private readonly newNotebookInput: HTMLInputElement;
	private readonly newNotebookError: HTMLElement;
	private readonly newNotebookParentHint: HTMLElement;
	/** The notebook being dragged in the sidebar, if any (see navItem). */
	private draggedNotebookPath: string | null = null;
	private readonly newNotebookButton: HTMLButtonElement;
	private readonly listPane: HTMLElement;
	private readonly listTitle: HTMLElement;
	private readonly listCount: HTMLElement;
	private readonly listBody: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly searchClear: HTMLButtonElement;
	private readonly editor: EditorPane;

	constructor(mountPoint: HTMLElement) {
		this.editor = new EditorPane({
			onEdit: (fileId, title, preview, local) => this.onEdit(fileId, title, preview, local),
			onOpened: (fileId, title) => {
				document.title = `${title} - NextNotes`;
				this.renderList();
				void this.refresh();
				this.markActiveRow(fileId);
			},
			onBack: () => this.closeNote(),
			noteMenuEntries: (fileId) => this.noteMenuEntries(fileId, true),
			moveMenuEntries: (fileId) => this.moveEntries(fileId),
			onShare: (fileId) => this.share(fileId),
			onFilesDroppedWithoutNote: (files) => void this.createNote(this.targetNotebookPath(), files),
			getNoteInfo: (fileId) => {
				const note = this.findNote(fileId);
				if (!note) {
					return null;
				}
				return {
					updatedAt: note.updatedAt,
					pinned: note.pinned,
					own: note.folder !== null,
					locationLabel: note.folder !== null ? notebookTrail(note.folder) : note.sharedBy ? t("Shared by {name}", { name: note.sharedBy }) : t("Shared by someone"),
				};
			},
		});

		// --- Navigation column -------------------------------------------
		const newNoteButton = h("button", { type: "button", class: "nn-button nn-button--primary nn-new-note-btn" }, icon("newNote"), h("span", { text: t("New note") }));
		newNoteButton.addEventListener("click", () => void this.createNote());

		this.navList = h("ul", { class: "nn-nav-list", role: "list" });
		this.notebookList = h("ul", { class: "nn-nav-list nn-notebooks", role: "list" });

		this.newNotebookButton = iconButton("folderPlus", t("New notebook"), "nn-new-notebook-btn");
		this.newNotebookButton.addEventListener("click", () => this.openNewNotebookForm());

		this.newNotebookInput = h("input", { type: "text", class: "nn-input nn-new-notebook-input", placeholder: t("Notebook name"), "aria-label": t("Notebook name"), maxlength: 200 });
		this.newNotebookError = h("div", { class: "nn-new-notebook-error nn-field-error", hidden: true });
		this.newNotebookParentHint = h("div", { class: "nn-new-notebook-parent", hidden: true });
		const createNotebook = h("button", { type: "submit", class: "nn-button nn-button--primary nn-button--small", text: t("Create") });
		const cancelNotebook = h("button", { type: "button", class: "nn-button nn-button--small nn-new-notebook-cancel", text: t("Cancel") });
		cancelNotebook.addEventListener("click", () => this.closeNewNotebookForm());
		this.newNotebookForm = h(
			"form",
			{ class: "nn-new-notebook-form", hidden: true },
			this.newNotebookParentHint,
			this.newNotebookInput,
			this.newNotebookError,
			h("div", { class: "nn-new-notebook-row" }, cancelNotebook, createNotebook),
		);
		this.newNotebookForm.addEventListener("submit", (event) => {
			event.preventDefault();
			void this.submitNewNotebook();
		});
		this.newNotebookInput.addEventListener("keydown", (event) => {
			if (event.key === "Escape") {
				event.preventDefault();
				this.closeNewNotebookForm();
			}
		});

		const settingsButton = h("button", { type: "button", class: "nn-nav-item nn-settings-btn", "aria-haspopup": "menu" }, icon("settings"), h("span", { class: "nn-nav-item__label", text: t("Display settings") }));
		settingsButton.addEventListener("click", () => showMenu(settingsButton, () => this.settingsEntries(), { align: "start" }));

		const navigation = h(
			"nav",
			{ class: "nn-navigation", "aria-label": t("Notebooks") },
			h("div", { class: "nn-navigation__header" }, newNoteButton),
			h(
				"div",
				{ class: "nn-navigation__scroll" },
				this.navList,
				h("div", { class: "nn-nav-caption" }, h("h2", { class: "nn-nav-caption__text", text: t("Notebooks") }), this.newNotebookButton),
				this.newNotebookForm,
				this.notebookList,
			),
			h("div", { class: "nn-navigation__footer" }, settingsButton),
		);
		const navBackdrop = h("div", { class: "nn-navigation-backdrop" });
		navBackdrop.addEventListener("click", () => this.setNavOpen(false));

		// --- Note list column --------------------------------------------
		const navToggle = iconButton("menu", t("Show notebooks"), "nn-nav-toggle");
		navToggle.addEventListener("click", () => this.setNavOpen(!this.root.classList.contains("nn-app--nav-open")));
		this.listTitle = h("h1", { class: "nn-list-header__title" });
		this.listCount = h("span", { class: "nn-list-header__count" });
		this.offlineIndicator = h("div", { class: "nn-sync-status", role: "status", "aria-live": "polite", hidden: true });
		const listNewNote = iconButton("newNote", t("New note"), "nn-list-new-note");
		listNewNote.addEventListener("click", () => void this.createNote());

		this.searchInput = h("input", { type: "search", class: "nn-search__input", placeholder: t("Search all notes"), "aria-label": t("Search all notes"), autocomplete: "off", spellcheck: "false" });
		this.searchClear = iconButton("close", t("Clear search"), "nn-search__clear");
		this.searchClear.hidden = true;
		this.searchInput.addEventListener("input", () => {
			this.query = this.searchInput.value;
			this.searchClear.hidden = this.query === "";
			this.renderList();
		});
		this.searchInput.addEventListener("keydown", (event) => {
			if (event.key === "Escape" && this.searchInput.value) {
				event.preventDefault();
				this.clearSearch();
			} else if (event.key === "ArrowDown") {
				event.preventDefault();
				this.listBody.querySelector<HTMLElement>(".nn-note-list-item")?.focus();
			}
		});
		this.searchClear.addEventListener("click", () => {
			this.clearSearch();
			this.searchInput.focus();
		});

		this.listBody = h("div", { class: "nn-list-body" });
		this.listBody.addEventListener("keydown", (event) => this.onListKeyDown(event));

		this.listPane = h(
			"section",
			{ class: "nn-list-pane", "aria-label": t("Notes") },
			h(
				"div",
				{ class: "nn-list-header" },
				navToggle,
				h("div", { class: "nn-list-header__heading" }, this.listTitle, this.listCount),
				// Sample notes, not the user's own - say so on every screen.
				isDemoHost() ? h("span", { class: "nn-demo-badge", text: t("Demo") }) : null,
				listNewNote,
			),
			this.offlineIndicator,
			h("div", { class: "nn-search", role: "search" }, icon("search", 18), this.searchInput, this.searchClear),
			this.listBody,
		);

		this.setupListFileDrop();

		const resizeHandle = h("div", { class: "nn-list-resize-handle", role: "separator", "aria-orientation": "vertical", "aria-label": t("Resize the note list") });

		this.root = h("div", { class: "nn-app" }, navigation, navBackdrop, this.listPane, resizeHandle, this.editor.element);
		if (!window.OC || isNativeHost()) {
			// Outside a Nextcloud page (native app WebViews), Nextcloud's
			// theme variables don't exist - app.css supplies defaults. Set on
			// <html>, not the app root: menus, dialogs and toasts are appended
			// to <body> and need the same variables and font.
			document.documentElement.classList.add("nn-standalone");
		}
		mountPoint.replaceChildren(this.root);

		this.setupListResize(resizeHandle);
		this.applyDensity();
		this.renderNavigation();
		this.renderList();

		// Opening a note pushes a history entry (see openNote()), so the
		// browser's Back/Forward - and a phone's back gesture - move between
		// notes and back to the list instead of leaving the app.
		window.addEventListener("popstate", () => this.openFromHash());
		this.exposeCommands();
		// A file dropped anywhere that doesn't accept it (the navigation,
		// the header...) must not make the browser open the file in this tab
		// and navigate away from the app.
		for (const type of ["dragover", "drop"] as const) {
			window.addEventListener(type, (event) => {
				if (isFileDrag(event) && !event.defaultPrevented) {
					event.preventDefault();
					if (event.dataTransfer) {
						event.dataTransfer.dropEffect = "none";
					}
				}
			});
		}
		window.addEventListener("hashchange", () => this.openFromHash());
		this.root.addEventListener("keydown", (event) => {
			if (event.key === "Escape" && this.root.classList.contains("nn-app--nav-open")) {
				event.preventDefault();
				this.setNavOpen(false);
				navToggle.focus();
			}
		});
		// Notes edited on another device/tab show up when coming back here.
		document.addEventListener("visibilitychange", () => {
			if (document.visibilityState === "visible") {
				void this.refresh();
			}
		});
		window.addEventListener("nn-outbox-changed", () => void this.countPending());
		onConnectivityChange((online) => {
			this.renderSyncStatus();
			if (online) {
				void this.flushOutbox().then(() => this.refresh());
			}
		});
		// Offline because requests failed or timed out (the device itself
		// still has a network): check now and then whether the server is
		// reachable again - a successful refresh switches back to online.
		setInterval(() => {
			if (!isOnline() && navigator.onLine && document.visibilityState === "visible") {
				void this.refresh();
			}
		}, RECONNECT_PROBE_MS);
		void this.loadSnapshot()
			.then(() => this.countPending())
			.then(() => {
				if (this.loaded) {
					this.openFromHash();
				}
				return this.refresh();
			})
			.then(() => {
				if (!this.editor.fileId) {
					this.openFromHash();
				}
				void this.flushOutbox();
			});
	}

	// --- Data ----------------------------------------------------------

	private async refresh(): Promise<void> {
		try {
			const [notes, shared, notebooks] = await Promise.all([notesApi.list(), notesApi.listSharedWithMe(), notebooksApi.list()]);
			const activeId = this.editor.fileId;
			const optimistic = activeId !== null ? this.findNote(activeId) : undefined;
			// Notes created offline exist only here until the outbox replays them.
			const localOnly = this.notes.filter((note) => note.fileId < 0);
			this.notes = [...localOnly, ...notes.filter((note) => !this.removed.has(note.fileId)).map(toListNote)];
			this.shared = shared.map(sharedToListNote);
			// Keep the optimistic title/preview for the note being typed in -
			// the server index only catches up on the next checkpoint.
			if (optimistic) {
				const fresh = this.findNote(optimistic.fileId);
				if (fresh) {
					fresh.title = optimistic.title;
					fresh.preview = optimistic.preview;
					fresh.updatedAt = Math.max(fresh.updatedAt, optimistic.updatedAt);
				}
			}
			this.notebooks = notebooks.length > 0 ? [...notebooks] : this.notebooks;
			// A note can live outside every known notebook (nested deeper
			// than the server lists, or its folder renamed in Files) - surface
			// its folder as a notebook rather than silently hiding it. The
			// sidebar orders them (see notebookTree()).
			for (const note of this.notes) {
				if (note.folder && !this.notebooks.some((notebook) => notebook.path === note.folder)) {
					this.notebooks.push({ name: notebookName(note.folder, []), path: note.folder, parent: parentNotebookPath(note.folder) });
				}
			}
			await this.applyPendingOps();
			if (this.collection.kind === "notebook" && !this.notebooks.some((notebook) => notebook.path === (this.collection as { path: string }).path)) {
				this.collection = { kind: "all" };
			}
			this.loaded = true;
			void this.saveSnapshot();
			void this.pushUnsyncedNotes().then(() => this.precacheNotes());
		} catch (error) {
			// Offline with a cached snapshot is a normal state, not an error.
			if (!isNetworkError(error) || !this.loaded) {
				showToast(isNetworkError(error) ? t("You're offline and there are no notes on this device yet.") : t("Couldn't load your notes. Check your connection and try again."), "error");
			}
			if (!this.loaded && isNetworkError(error)) {
				this.loaded = true;
			}
		}
		this.renderNavigation();
		this.renderList();
		this.renderSyncStatus();
		this.editor.refreshMeta();
	}

	/** Entry points for a native shell's menus and shortcuts (e.g. the Mac
	 * app's File > New Note), called via evaluateJavaScript. */
	private exposeCommands(): void {
		const commands: Record<string, () => void> = {
			newNote: () => void this.createNote(),
			newNotebook: () => {
				this.setNavOpen(true);
				this.openNewNotebookForm();
			},
			find: () => {
				this.root.classList.remove("nn-app--show-editor");
				this.searchInput.focus();
				this.searchInput.select();
			},
			deleteNote: () => {
				if (this.editor.fileId !== null && this.findNote(this.editor.fileId)?.folder !== null) {
					void this.deleteNote(this.editor.fileId);
				}
			},
			refresh: () => void this.flushOutbox().then(() => this.refresh()),
			signOut: () => void this.signOut(),
		};
		(window as unknown as { nextnotes: { command(name: string): boolean } }).nextnotes = {
			command: (name) => {
				const run = commands[name];
				run?.();
				return Boolean(run);
			},
		};
	}

	// --- Offline: snapshot, outbox, precache --------------------------------

	private async loadSnapshot(): Promise<void> {
		const snapshot = await localDb
			.get<{ notes: ListNote[]; shared: ListNote[]; notebooks: Notebook[] }>("kv", "lists")
			.catch(() => undefined);
		if (!snapshot || this.loaded) {
			return;
		}
		this.notes = snapshot.notes;
		this.shared = snapshot.shared;
		this.notebooks = snapshot.notebooks.length > 0 ? snapshot.notebooks : this.notebooks;
		this.loaded = true;
		this.renderNavigation();
		this.renderList();
	}

	private async saveSnapshot(): Promise<void> {
		await localDb.put("kv", { notes: this.notes, shared: this.shared, notebooks: this.notebooks }, "lists").catch(() => undefined);
	}

	private async countPending(): Promise<void> {
		this.pendingCount = (await outbox.all()).length;
		this.renderSyncStatus();
	}

	/** Re-applies queued changes on top of freshly fetched server lists, so
	 * offline changes don't flicker back until they've been replayed. */
	private async applyPendingOps(): Promise<void> {
		const ops = await outbox.all();
		this.pendingCount = ops.length;
		for (const op of ops) {
			this.applyOpLocally(op);
		}
	}

	private applyOpLocally(op: OutboxOp): void {
		switch (op.kind) {
			case "moveNote": {
				const note = this.findNote(op.fileId);
				if (note) {
					note.folder = op.folder;
				}
				break;
			}
			case "pinNote": {
				const note = this.findNote(op.fileId);
				if (note) {
					note.pinned = op.pinned;
				}
				break;
			}
			case "deleteNote":
				this.notes = this.notes.filter((note) => note.fileId !== op.fileId);
				break;
			case "createNotebook": {
				const path = `${op.parent}/${op.name}`;
				if (!this.notebooks.some((notebook) => notebook.path === path)) {
					this.notebooks.push({ name: op.name, path, parent: op.parent });
				}
				break;
			}
			case "renameNotebook":
				this.relocateNotebook(op.path, `${parentNotebookPath(op.path)}/${op.newName}`);
				break;
			case "moveNotebook":
				this.relocateNotebook(op.path, `${op.parent}/${op.path.split("/").pop()}`);
				break;
			case "deleteNotebook": {
				this.notebooks = this.notebooks.filter((notebook) => !isWithinNotebook(notebook.path, op.path));
				this.notes = this.notes.filter((note) => note.folder === null || !isWithinNotebook(note.folder, op.path));
				if (this.collection.kind === "notebook" && isWithinNotebook(this.collection.path, op.path)) {
					this.collection = { kind: "all" };
				}
				break;
			}
			default:
				break;
		}
	}

	/** A notebook renamed or moved: it, the notebooks inside it and their
	 * notes all get the new path prefix - and so does the open collection. */
	private relocateNotebook(from: string, to: string): void {
		if (from === to) {
			return;
		}
		for (const notebook of this.notebooks) {
			if (isWithinNotebook(notebook.path, from)) {
				if (notebook.path === from) {
					notebook.name = to.split("/").pop() ?? notebook.name;
					notebook.parent = parentNotebookPath(to);
				} else if (notebook.parent) {
					notebook.parent = rebaseNotebookPath(notebook.parent, from, to);
				}
				notebook.path = rebaseNotebookPath(notebook.path, from, to);
			}
		}
		for (const note of this.notes) {
			if (note.folder !== null) {
				note.folder = rebaseNotebookPath(note.folder, from, to);
			}
		}
		if (this.collection.kind === "notebook") {
			this.collection = { kind: "notebook", path: rebaseNotebookPath(this.collection.path, from, to) };
		}
		this.collapsedNotebooks = new Set([...this.collapsedNotebooks].map((path) => rebaseNotebookPath(path, from, to)));
		this.saveCollapsedNotebooks();
	}

	/**
	 * Runs `call` against the server when online; when offline (or the
	 * request can't reach the server) queues `op` for later instead. The
	 * caller applies the change to the local lists either way. Resolves
	 * true when the change was accepted (sent or queued), false when the
	 * server rejected it.
	 */
	private async perform<T>(op: OutboxOp, call: () => Promise<T>): Promise<{ ok: boolean; result?: T; queued?: boolean; error?: unknown }> {
		if (isOnline()) {
			try {
				return { ok: true, result: await call() };
			} catch (error) {
				if (!isNetworkError(error)) {
					return { ok: false, error };
				}
			}
		}
		await outbox.enqueue(op);
		this.pendingCount += 1;
		this.renderSyncStatus();
		void this.saveSnapshot();
		return { ok: true, queued: true };
	}

	/** Replays queued offline changes in order. Stops at the first network
	 * failure (retried on the next reconnect); a change the server rejects
	 * (e.g. the note was deleted elsewhere) is dropped with a notice. */
	private async flushOutbox(): Promise<void> {
		if (this.flushing || !isOnline()) {
			return;
		}
		this.flushing = true;
		let replayed = 0;
		try {
			for (const op of await outbox.all()) {
				try {
					await this.replay(op);
					replayed += 1;
				} catch (error) {
					if (isNetworkError(error)) {
						break;
					}
					showToast(
						op.kind === "uploadAsset" && error instanceof UploadTooLargeError
							? uploadFailureMessage({ kind: "offlineFile", filename: op.filename }, error)
							: t("A change made offline couldn't be applied ({change}) and was skipped.", { change: outboxChangeName(op.kind) }),
						"error",
					);
				}
				await outbox.remove(op.seq);
			}
		} finally {
			this.flushing = false;
			await this.countPending();
		}
		if (replayed > 0) {
			await this.refresh();
		}
	}

	private async replay(op: OutboxOp): Promise<void> {
		switch (op.kind) {
			case "createNote":
				await this.replayCreate(op.tempId, op.path);
				return;
			case "moveNote":
				await notesApi.move(op.fileId, op.folder);
				return;
			case "pinNote":
				await notesApi.pin(op.fileId, op.pinned);
				return;
			case "deleteNote":
				await notesApi.delete(op.fileId);
				await deleteLocalCopy(op.fileId);
				return;
			case "createNotebook":
				await notebooksApi.create(op.name, op.parent);
				return;
			case "renameNotebook":
				await notebooksApi.rename(op.path, op.newName);
				return;
			case "moveNotebook":
				await notebooksApi.move(op.path, op.parent);
				return;
			case "deleteNotebook":
				await notebooksApi.delete(op.path);
				return;
			case "uploadAsset":
				await this.replayUpload(op.fileId, op.blobKey, op.filename, op.assetKind);
				return;
		}
	}

	/**
	 * A note created offline reaches the server: it's created *with* this
	 * device's Yjs history (NoteApiController::create), then the local copy
	 * moves to the real id. If the note is open, it's closed first so
	 * nothing typed meanwhile is lost, and reopened under its real id.
	 */
	private async replayCreate(tempId: number, path: string): Promise<void> {
		const update = await readLocalCopy(tempId);
		let initial: { contentJson: unknown; crdtBase64: string } | undefined;
		if (update) {
			const doc = new Y.Doc();
			Y.applyUpdate(doc, update);
			initial = { contentJson: yDocToProsemirrorJSON(doc, YJS_CONTENT_FIELD), crdtBase64: bytesToBase64(update) };
			doc.destroy();
		}
		const created = await notesApi.create(path, "Untitled note", initial);
		notePromoted(tempId, created.fileId);
		const note = this.notes.find((candidate) => candidate.fileId === tempId);
		if (note) {
			note.fileId = created.fileId;
		}
		if (this.freshlyCreated.delete(tempId)) {
			this.freshlyCreated.add(created.fileId);
		}
		await updateNoteMeta(created.fileId, { syncedAt: created.updatedAt, permission: "write" });

		// An open note keeps its editor and syncs whatever was typed since
		// the read above itself.
		const promoted = await this.editor.promote(tempId, created.fileId);
		if (!promoted) {
			const latest = await readLocalCopy(tempId);
			if (latest) {
				await mergeIntoLocalCopy(created.fileId, latest);
			}
		}
		await deleteLocalCopy(tempId);
		await outbox.rewriteFileId(tempId, created.fileId);

		if (promoted) {
			history.replaceState(null, "", noteHash(created.fileId));
			this.markActiveRow(created.fileId);
			this.editor.refreshMeta();
		}
		this.renderList();
	}

	/**
	 * Uploads a file that was added offline and points the note's node at
	 * the uploaded asset - through the open editor if the note is open,
	 * otherwise directly in the note's Yjs document via a short sync.
	 */
	private async replayUpload(fileId: number, blobKey: string, filename: string, assetKind: "asset" | "attachment"): Promise<void> {
		const blob = await pendingBlob(blobKey);
		if (!blob) {
			return;
		}
		const { assetId } = await assetsApi.upload(fileId, blob, filename, assetKind);
		const pendingSrc = `${PENDING_PREFIX}${blobKey}`;
		const realSrc = assetsApi.assetUrl(fileId, assetKind, assetId);

		const editor = this.editor.fileId === fileId ? this.editor.editor : null;
		if (editor) {
			const tr = editor.state.tr;
			editor.state.doc.descendants((node, pos) => {
				if (node.attrs.src === pendingSrc) {
					tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: realSrc });
				}
			});
			editor.view.dispatch(tr);
		} else {
			const session = openNoteCollabSession(fileId);
			try {
				await Promise.race([session.synced, new Promise((_, reject) => setTimeout(() => reject(new NetworkError()), 15_000))]);
				const visit = (node: Y.XmlFragment | Y.XmlElement) => {
					for (const child of node.toArray()) {
						if (child instanceof Y.XmlElement) {
							if (child.getAttribute("src") === pendingSrc) {
								child.setAttribute("src", realSrc);
							}
							visit(child);
						}
					}
				};
				session.document.transact(() => visit(session.document.getXmlFragment(YJS_CONTENT_FIELD)));
				// Let the update reach the server and the local copy.
				await new Promise((resolve) => setTimeout(resolve, 500));
			} finally {
				session.destroy();
			}
		}
		await deletePendingAsset(blobKey);
	}

	/** Keeps an up-to-date copy of every note on this device, taken from
	 * the server's own Yjs history - see offline/docs.ts. */
	private async precacheNotes(): Promise<void> {
		if (this.precaching || !isOnline()) {
			return;
		}
		this.precaching = true;
		try {
			const queue = [...this.notes, ...this.shared].filter((note) => note.fileId > 0 && note.fileId !== this.editor.fileId);
			const worker = async () => {
				for (let note = queue.shift(); note && isOnline(); note = queue.shift()) {
					const meta = await getNoteMeta(note.fileId);
					if (meta && meta.syncedAt >= note.updatedAt) {
						continue;
					}
					try {
						const state = await notesApi.state(note.fileId);
						if (state.crdtBase64) {
							const update = base64ToBytes(state.crdtBase64);
							await mergeIntoLocalCopy(note.fileId, update);
							await this.prefetchAssets(note.fileId, update);
						} else {
							await this.seedViaSync(note.fileId);
						}
						await updateNoteMeta(note.fileId, { syncedAt: Math.max(note.updatedAt, state.updatedAt) });
					} catch {
						// Skipped for now; retried on the next refresh.
					}
				}
			};
			await Promise.all([worker(), worker()]);
		} finally {
			this.precaching = false;
		}
	}

	/** Fetches a note's images/attachments/drawings so they're available
	 * offline: on the web the service worker keeps them, in the native apps
	 * the shell's scheme handler keeps a disk copy of whatever it proxies. */
	private async prefetchAssets(fileId: number, update: Uint8Array): Promise<void> {
		const native = isNativeHost();
		if (!native && !navigator.serviceWorker?.controller) {
			return;
		}
		const cache = native ? null : await caches.open("nextnotes-assets-v1").catch(() => null);
		for (const url of assetUrlsInUpdate(update, (assetId) => assetsApi.assetUrl(fileId, "shapes", assetId))) {
			if (cache && (await cache.match(url))) {
				continue;
			}
			await fetch(url, { credentials: "same-origin" }).catch(() => undefined);
		}
	}

	/**
	 * Notes edited on this device while offline and closed since: their
	 * edits live only in the local copy until a sync session sends them.
	 * Open each one briefly in the background so nothing waits for the
	 * user to reopen it.
	 */
	private async pushUnsyncedNotes(): Promise<void> {
		if (!isOnline()) {
			return;
		}
		for (const fileId of await unsyncedNoteIds()) {
			if (fileId === this.editor.fileId || !this.findNote(fileId)) {
				continue;
			}
			const session = openNoteCollabSession(fileId);
			try {
				await Promise.race([session.synced, new Promise((_, reject) => setTimeout(() => reject(new NetworkError()), 15_000))]);
				for (let waited = 0; session.provider?.hasUnsyncedChanges && waited < 5000; waited += 100) {
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
				await new Promise((resolve) => setTimeout(resolve, 1500));
			} catch {
				// Still unreachable - retried on the next reconnect/refresh.
			} finally {
				session.destroy();
			}
		}
	}

	/** A note never opened in the editor has no Yjs history on the server
	 * yet - one short sync lets the server create it (and this device keep it). */
	private async seedViaSync(fileId: number): Promise<void> {
		const session = openNoteCollabSession(fileId);
		try {
			await Promise.race([session.synced, new Promise((_, reject) => setTimeout(() => reject(new Error("sync timeout")), 10_000))]);
			await new Promise((resolve) => setTimeout(resolve, 50));
		} finally {
			session.destroy();
		}
	}

	private renderSyncStatus(): void {
		const offline = !isOnline();
		const pending = this.pendingCount;
		this.offlineIndicator.hidden = !offline && pending === 0;
		this.root.classList.toggle("nn-app--offline", offline);
		if (this.offlineIndicator.hidden) {
			return;
		}
		const text = offline
			? pending > 0
				? n("Offline · {count} change will sync", "Offline · {count} changes will sync", pending)
				: t("Offline · changes are saved on this device")
			: n("Syncing {count} change…", "Syncing {count} changes…", pending);
		this.offlineIndicator.replaceChildren(icon(offline ? "cloudOff" : "cloudSync", 16), h("span", { text }));
		this.offlineIndicator.title = offline ? t("You're offline. Notes you edit or create are kept on this device and sync automatically when you're back online.") : "";
	}

	private findNote(fileId: number): ListNote | undefined {
		return this.notes.find((note) => note.fileId === fileId) ?? this.shared.find((note) => note.fileId === fileId);
	}

	private notesInCollection(collection: Collection): ListNote[] {
		switch (collection.kind) {
			case "all":
				return this.notes;
			case "shared":
				return this.shared;
			case "notebook":
				return this.notes.filter((note) => note.folder === collection.path);
		}
	}

	private collectionTitle(): string {
		if (this.query.trim()) {
			return t("Search");
		}
		switch (this.collection.kind) {
			case "all":
				return t("All notes");
			case "shared":
				return t("Shared with me");
			case "notebook":
				return notebookName(this.collection.path, this.notebooks);
		}
	}

	/** New notes go into the notebook being viewed, else the default one. */
	private targetNotebookPath(): string {
		return this.collection.kind === "notebook" ? this.collection.path : DEFAULT_NOTEBOOK_PATH;
	}

	// --- Navigation rendering ------------------------------------------

	private renderNavigation(): void {
		this.navList.replaceChildren(
			this.navItem({ kind: "all" }, "allNotes", t("All notes"), this.notes.length),
			this.navItem({ kind: "shared" }, "shared", t("Shared with me"), this.shared.length),
		);
		const items: HTMLLIElement[] = [];
		let hiddenBelow: string | null = null;
		for (const row of notebookTree(this.notebooks)) {
			const { notebook } = row;
			// Rows inside a collapsed notebook are skipped until the tree
			// leaves it (depth-first order keeps a subtree contiguous).
			if (hiddenBelow !== null && isWithinNotebook(notebook.path, hiddenBelow)) {
				continue;
			}
			hiddenBelow = null;
			const collapsed = row.hasChildren && this.collapsedNotebooks.has(notebook.path);
			if (collapsed) {
				hiddenBelow = notebook.path;
			}
			// A collapsed notebook counts what's hidden inside it too.
			const count = this.notes.filter((note) => note.folder !== null && (collapsed ? isWithinNotebook(note.folder, notebook.path) : note.folder === notebook.path)).length;
			items.push(this.navItem({ kind: "notebook", path: notebook.path }, "folder", notebook.name, count, notebook, { depth: row.depth, hasChildren: row.hasChildren, collapsed }));
		}
		this.notebookList.replaceChildren(...items);
	}

	private navItem(
		collection: Collection,
		iconName: IconName,
		label: string,
		count: number,
		notebook?: Notebook,
		tree: { depth: number; hasChildren: boolean; collapsed: boolean } = { depth: 0, hasChildren: false, collapsed: false },
	): HTMLLIElement {
		const active = !this.query.trim() && isSameCollection(collection, this.collection);
		const link = h(
			"a",
			{ class: "nn-nav-item__link", href: "#", "aria-current": active ? "page" : undefined },
			icon(iconName),
			h("span", { class: "nn-nav-item__label nn-sidebar-heading", text: label }),
			count > 0 ? h("span", { class: "nn-counter", text: count }) : null,
		);
		link.addEventListener("click", (event) => {
			event.preventDefault();
			this.selectCollection(collection);
		});
		const li = h("li", { class: `nn-nav-item${active ? " nn-nav-item--active" : ""}${notebook ? " nn-notebook" : ""}` }, link);

		if (notebook) {
			li.dataset.notebookPath = notebook.path;
			li.style.setProperty("--nn-tree-depth", String(tree.depth));
			if (notebook.path !== DEFAULT_NOTEBOOK_PATH) {
				// Every notebook row reserves the chevron's space, so names
				// line up whether or not a sibling has sub-notebooks.
				const toggle = tree.hasChildren
					? iconButton(tree.collapsed ? "chevronRight" : "chevronDown", tree.collapsed ? t("Expand {name}", { name: notebook.name }) : t("Collapse {name}", { name: notebook.name }), "nn-notebook-toggle")
					: h("span", { class: "nn-notebook-toggle nn-notebook-toggle--leaf", "aria-hidden": "true" });
				if (tree.hasChildren) {
					toggle.setAttribute("aria-expanded", String(!tree.collapsed));
					toggle.addEventListener("click", (event) => {
						event.stopPropagation();
						this.setNotebookCollapsed(notebook.path, !tree.collapsed);
					});
				}
				li.prepend(toggle);
				li.classList.add("nn-notebook--nested");
			}
			const menuButton = iconButton("more", t("More actions for {name}", { name: notebook.name }), "nn-nav-item__menu nn-notebook-menu-btn");
			menuButton.setAttribute("aria-haspopup", "menu");
			menuButton.addEventListener("click", (event) => {
				event.stopPropagation();
				showMenu(menuButton, () => this.notebookMenuEntries(li, notebook));
			});
			li.appendChild(menuButton);

			// Drag a notebook onto another one to nest it there.
			if (notebook.path !== DEFAULT_NOTEBOOK_PATH) {
				link.draggable = true;
				link.addEventListener("dragstart", (event) => {
					event.dataTransfer?.setData(NOTEBOOK_DRAG_MIME_TYPE, notebook.path);
					if (event.dataTransfer) {
						event.dataTransfer.effectAllowed = "move";
					}
					this.draggedNotebookPath = notebook.path;
				});
				link.addEventListener("dragend", () => {
					this.draggedNotebookPath = null;
				});
			}

			// Drop a dragged note row - or notebook - here to move it inside.
			const accepts = (event: DragEvent): boolean => {
				const types = event.dataTransfer?.types ?? [];
				if (types.includes(NOTE_DRAG_MIME_TYPE)) {
					return true;
				}
				// dataTransfer's data can't be read during dragover, so the
				// dragged notebook is remembered from its dragstart.
				const dragged = this.draggedNotebookPath;
				return types.includes(NOTEBOOK_DRAG_MIME_TYPE) && dragged !== null && this.canMoveNotebook(dragged, notebook.path);
			};
			li.addEventListener("dragover", (event) => {
				if (!accepts(event)) {
					return;
				}
				event.preventDefault();
				event.dataTransfer!.dropEffect = "move";
				li.classList.add("nn-notebook--drop-target");
			});
			li.addEventListener("dragleave", (event) => {
				if (!li.contains(event.relatedTarget as Node)) {
					li.classList.remove("nn-notebook--drop-target");
				}
			});
			li.addEventListener("drop", (event) => {
				event.preventDefault();
				li.classList.remove("nn-notebook--drop-target");
				const draggedNotebook = event.dataTransfer?.getData(NOTEBOOK_DRAG_MIME_TYPE);
				if (draggedNotebook) {
					this.draggedNotebookPath = null;
					if (this.canMoveNotebook(draggedNotebook, notebook.path)) {
						void this.moveNotebook(draggedNotebook, notebook.path);
					}
					return;
				}
				const fileId = Number(event.dataTransfer?.getData(NOTE_DRAG_MIME_TYPE));
				if (fileId) {
					void this.moveNote(fileId, notebook.path);
				}
			});
		}
		return li;
	}

	private setNotebookCollapsed(path: string, collapsed: boolean): void {
		if (collapsed) {
			this.collapsedNotebooks.add(path);
		} else {
			this.collapsedNotebooks.delete(path);
		}
		this.saveCollapsedNotebooks();
		this.renderNavigation();
	}

	private saveCollapsedNotebooks(): void {
		try {
			localStorage.setItem(COLLAPSED_NOTEBOOKS_STORAGE_KEY, JSON.stringify([...this.collapsedNotebooks]));
		} catch {
			// per-device convenience only
		}
	}

	/** Opens every collapsed notebook above `path`, so it's visible in the tree. */
	private revealNotebook(path: string): void {
		let changed = false;
		for (const collapsed of [...this.collapsedNotebooks]) {
			if (collapsed !== path && isWithinNotebook(path, collapsed)) {
				this.collapsedNotebooks.delete(collapsed);
				changed = true;
			}
		}
		if (changed) {
			this.saveCollapsedNotebooks();
		}
	}

	private selectCollection(collection: Collection): void {
		this.collection = collection;
		if (collection.kind === "notebook") {
			this.revealNotebook(collection.path);
		}
		try {
			localStorage.setItem(COLLECTION_STORAGE_KEY, JSON.stringify(collection));
		} catch {
			// per-device convenience only
		}
		if (this.query) {
			this.searchInput.value = "";
			this.query = "";
			this.searchClear.hidden = true;
		}
		this.setNavOpen(false);
		const activeId = this.editor.fileId;
		if (activeId !== null && !this.notesInCollection(collection).some((note) => note.fileId === activeId)) {
			this.closeNote();
		}
		this.renderNavigation();
		this.renderList();
		this.listBody.scrollTop = 0;
	}

	private setNavOpen(open: boolean): void {
		this.root.classList.toggle("nn-app--nav-open", open);
		if (open) {
			this.root.querySelector<HTMLElement>(".nn-nav-item--active .nn-nav-item__link, .nn-nav-item__link")?.focus();
		}
	}

	private notebookMenuEntries(li: HTMLLIElement, notebook: Notebook): MenuEntry[] {
		const entries: MenuEntry[] = [
			{ label: t("New note here"), icon: "newNote", onSelect: () => void this.createNote(notebook.path) },
			{ label: t("New notebook inside"), icon: "folderPlus", onSelect: () => this.openNewNotebookForm(notebook.path) },
		];
		// The default notebook is the fixed /Notes root - there's no route
		// that can rename, move or delete it (see NotebookController).
		if (notebook.path !== DEFAULT_NOTEBOOK_PATH) {
			entries.push({ label: t("Rename"), icon: "rename", onSelect: () => this.startRenamingNotebook(li, notebook) });
			const targets = this.notebookMoveTargets(notebook);
			if (targets.length > 0) {
				entries.push({ label: t("Move to…"), icon: "folderMove", submenu: () => targets });
			}
			entries.push("separator", { label: t("Delete notebook"), icon: "delete", danger: true, onSelect: () => void this.deleteNotebook(notebook) });
		}
		return entries;
	}

	/** Where a notebook can go: anywhere but inside itself, or where it already is. */
	private canMoveNotebook(path: string, parent: string): boolean {
		return path !== DEFAULT_NOTEBOOK_PATH && !isWithinNotebook(parent, path) && parentNotebookPath(path) !== parent;
	}

	private notebookMoveTargets(notebook: Notebook): MenuEntry[] {
		return notebookTree(this.notebooks)
			.filter((row) => !isWithinNotebook(row.notebook.path, notebook.path))
			.map((row) => {
				const here = parentNotebookPath(notebook.path) === row.notebook.path;
				return {
					label: row.notebook.path === DEFAULT_NOTEBOOK_PATH ? t("Notes (top level)") : row.notebook.name,
					icon: "folder" as const,
					indent: row.notebook.path === DEFAULT_NOTEBOOK_PATH ? 0 : row.depth,
					checked: here ? true : undefined,
					onSelect: () => {
						if (!here) {
							void this.moveNotebook(notebook.path, row.notebook.path);
						}
					},
				};
			});
	}

	private async moveNotebook(path: string, parent: string): Promise<void> {
		const name = path.split("/").pop() ?? path;
		if (this.notebooks.some((notebook) => notebook.parent === parent && notebook.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
			showToast(t("There's already a notebook called \"{name}\" there.", { name }), "error");
			return;
		}
		const op: OutboxOp = { kind: "moveNotebook", path, parent };
		const outcome = await this.perform(op, () => notebooksApi.move(path, parent));
		if (!outcome.ok) {
			const error = outcome.error;
			showToast(error instanceof Error && error.message.includes("409") ? t("There's already a notebook called \"{name}\" there.", { name }) : t("Couldn't move the notebook."), "error");
			return;
		}
		this.applyOpLocally(op);
		const moved = `${parent}/${name}`;
		this.revealNotebook(moved);
		this.saveCollection();
		showToast(parent === DEFAULT_NOTEBOOK_PATH ? t("Moved \"{name}\" to the top level", { name }) : t("Moved \"{name}\" to {notebook}", { name, notebook: notebookTrail(parent) }));
		this.renderNavigation();
		this.renderList();
		this.editor.refreshMeta();
		if (!outcome.queued) {
			void this.refresh();
		}
	}

	private saveCollection(): void {
		try {
			localStorage.setItem(COLLECTION_STORAGE_KEY, JSON.stringify(this.collection));
		} catch {
			// per-device convenience only
		}
	}

	private startRenamingNotebook(li: HTMLLIElement, notebook: Notebook): void {
		const input = h("input", { type: "text", class: "nn-input nn-notebook-rename-input", "aria-label": t("Notebook name"), value: notebook.name });
		const form = h("form", { class: "nn-notebook-rename-form" }, icon("folder"), input);
		li.replaceChildren(form);
		input.focus();
		input.select();

		let settled = false;
		const finish = () => {
			if (!settled) {
				settled = true;
				this.renderNavigation();
			}
		};
		const reject = (message: string) => {
			input.setCustomValidity(message);
			input.reportValidity();
			input.addEventListener("input", () => input.setCustomValidity(""), { once: true });
		};
		input.addEventListener("keydown", (event) => {
			if (event.key === "Escape") {
				event.preventDefault();
				finish();
			}
		});
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			const newName = input.value.trim();
			if (!newName || newName === notebook.name) {
				finish();
				return;
			}
			const invalid = notebookNameError(newName);
			if (invalid) {
				reject(invalid);
				return;
			}
			const parent = parentNotebookPath(notebook.path);
			if (this.notebooks.some((other) => other !== notebook && other.parent === parent && other.name.toLocaleLowerCase() === newName.toLocaleLowerCase())) {
				reject("A notebook with this name already exists.");
				return;
			}
			const op: OutboxOp = { kind: "renameNotebook", path: notebook.path, newName };
			void this.perform(op, () => notebooksApi.rename(notebook.path, newName))
				.then((outcome) => {
					if (!outcome.ok) {
						throw outcome.error;
					}
					settled = true;
					this.applyOpLocally(op);
					this.saveCollection();
					this.renderNavigation();
					this.renderList();
					this.editor.refreshMeta();
					if (!outcome.queued) {
						void this.refresh();
					}
				})
				.catch(() => reject("A notebook with this name already exists."));
		});
		// Clicking away commits, like any inline-edit field.
		form.addEventListener("focusout", () => {
			setTimeout(() => {
				if (!settled && !form.contains(document.activeElement)) {
					form.requestSubmit();
				}
			}, 0);
		});
	}

	private async deleteNotebook(notebook: Notebook): Promise<void> {
		const count = this.notes.filter((note) => note.folder !== null && isWithinNotebook(note.folder, notebook.path)).length;
		const nested = this.notebooks.filter((other) => other.path !== notebook.path && isWithinNotebook(other.path, notebook.path)).length;
		const notebooksInside = nested > 0 ? n("{count} notebook", "{count} notebooks", nested) : null;
		const notesInside = count > 0 ? n("{count} note", "{count} notes", count) : null;
		const contents = notebooksInside && notesInside ? t("{notebooks} and {notes}", { notebooks: notebooksInside, notes: notesInside }) : (notebooksInside ?? notesInside);
		const confirmed = await confirmDialog({
			title: t("Delete \"{name}\"?", { name: notebook.name }),
			message: contents ? t("The notebook and the {contents} in it will be moved to the trash. You can restore them from the Files app's Deleted files.", { contents }) : t("The notebook will be moved to the trash."),
			confirmLabel: t("Delete notebook"),
			danger: true,
		});
		if (!confirmed) {
			return;
		}
		const op: OutboxOp = { kind: "deleteNotebook", path: notebook.path };
		const outcome = await this.perform(op, () => notebooksApi.delete(notebook.path));
		if (!outcome.ok) {
			showToast(t("Couldn't delete the notebook."), "error");
			return;
		}
		// Before the notebook's notes are dropped from the lists below.
		const activeNote = this.editor.fileId !== null ? this.findNote(this.editor.fileId) : undefined;
		this.applyOpLocally(op);
		if (activeNote?.folder && isWithinNotebook(activeNote.folder, notebook.path)) {
			this.closeNote();
		}
		this.renderNavigation();
		this.renderList();
		if (!outcome.queued) {
			void this.refresh();
		}
	}

	private openNewNotebookForm(parent = DEFAULT_NOTEBOOK_PATH): void {
		this.newNotebookParent = parent;
		this.newNotebookForm.hidden = false;
		this.newNotebookButton.hidden = true;
		this.newNotebookInput.value = "";
		this.newNotebookInput.placeholder = parent === DEFAULT_NOTEBOOK_PATH ? t("Notebook name") : t("Notebook in {name}", { name: notebookName(parent, this.notebooks) });
		this.newNotebookParentHint.hidden = parent === DEFAULT_NOTEBOOK_PATH;
		this.newNotebookParentHint.replaceChildren(icon("folder", 16), h("span", { text: t("Inside {notebook}", { notebook: notebookTrail(parent) }) }));
		this.newNotebookError.hidden = true;
		this.newNotebookInput.focus();
	}

	private closeNewNotebookForm(): void {
		this.newNotebookForm.hidden = true;
		this.newNotebookButton.hidden = false;
		this.newNotebookError.hidden = true;
	}

	private async submitNewNotebook(): Promise<void> {
		const name = this.newNotebookInput.value.trim();
		if (!name) {
			return;
		}
		const parent = this.newNotebookParent;
		const invalid = notebookNameError(name);
		if (invalid) {
			this.newNotebookError.textContent = invalid;
			this.newNotebookError.hidden = false;
			this.newNotebookInput.focus();
			return;
		}
		this.newNotebookError.hidden = true;
		if (this.notebooks.some((notebook) => notebook.parent === parent && notebook.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
			this.newNotebookError.textContent = t("A notebook with this name already exists.");
			this.newNotebookError.hidden = false;
			this.newNotebookInput.focus();
			return;
		}
		try {
			const op: OutboxOp = { kind: "createNotebook", name, parent };
			const outcome = await this.perform(op, () => notebooksApi.create(name, parent));
			if (!outcome.ok) {
				throw outcome.error;
			}
			const path = outcome.result?.path ?? `${parent}/${name}`;
			this.closeNewNotebookForm();
			if (outcome.queued) {
				this.applyOpLocally(op);
			} else {
				await this.refresh();
			}
			this.selectCollection({ kind: "notebook", path });
		} catch (error) {
			// Most likely a 409 for a duplicate name - keep the form open
			// with the name still filled in so it can be adjusted.
			this.newNotebookError.textContent = error instanceof Error && error.message.includes("409") ? t("A notebook with this name already exists.") : t("Couldn't create that notebook - try again.");
			this.newNotebookError.hidden = false;
			this.newNotebookInput.focus();
		}
	}

	private settingsEntries(): MenuEntry[] {
		const update = (patch: Partial<Settings>) => {
			this.settings = { ...this.settings, ...patch };
			saveSettings(this.settings);
			this.applyDensity();
			this.renderList();
		};
		return [
			{ label: t("Sort by date edited"), keepOpen: true, checked: this.settings.sortOrder === "modified", onSelect: () => update({ sortOrder: "modified" }) },
			{ label: t("Sort by title"), keepOpen: true, checked: this.settings.sortOrder === "title", onSelect: () => update({ sortOrder: "title" }) },
			"separator",
			{ label: t("Group by date"), keepOpen: true, checked: this.settings.groupByDate, onSelect: () => update({ groupByDate: !this.settings.groupByDate }) },
			{ label: t("Compact note list"), keepOpen: true, checked: this.settings.compactList, onSelect: () => update({ compactList: !this.settings.compactList }) },
			// The native apps' account lives in the shell (Keychain).
			...(isNativeHost()
				? ([
						"separator",
						// Shown by the shell: the notices of the libraries in the app.
						{ label: t("Open-source licences"), onSelect: () => void postToHost({ type: "showLicenses" }) },
						{ label: isDemoHost() ? t("Leave the demo") : t("Sign out"), icon: "signOut" as const, onSelect: () => void this.signOut() },
					] as MenuEntry[])
				: []),
			// Offered by the browser once the app is installable (see pwa.ts).
			...(canInstallApp() ? (["separator", { label: t("Install NextNotes as an app"), icon: "download" as const, onSelect: () => void installApp() }] as MenuEntry[]) : []),
		];
	}

	private async signOut(): Promise<void> {
		if (isDemoHost()) {
			const leave = await confirmDialog({
				title: t("Leave the demo?"),
				message: t("The sample notes and everything you changed in them are discarded."),
				confirmLabel: t("Leave the demo"),
			});
			if (leave) {
				postToHost({ type: "signOut" });
			}
			return;
		}
		const pending = (await outbox.all()).length;
		const confirmed = await confirmDialog({
			title: t("Sign out of NextNotes?"),
			message: pending > 0 ? n("{count} change hasn't synced yet and will be lost. Notes on the server stay as they are.", "{count} changes haven't synced yet and will be lost. Notes on the server stay as they are.", pending) : t("Notes stay on your server. This device's offline copies are removed."),
			confirmLabel: t("Sign out"),
			danger: pending > 0,
		});
		if (confirmed) {
			postToHost({ type: "signOut" });
		}
	}

	private applyDensity(): void {
		this.root.classList.toggle("nn-density-compact", this.settings.compactList);
	}

	// --- Note list rendering --------------------------------------------

	private visibleNotes(): { notes: ListNote[]; searching: boolean } {
		if (this.query.trim()) {
			return { notes: [...this.notes, ...this.shared].filter((note) => matchesQuery(note, this.query)), searching: true };
		}
		return { notes: this.notesInCollection(this.collection), searching: false };
	}

	private renderList(): void {
		const focusedRow = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>(".nn-note-list-item");
		const focusedFileId = focusedRow && this.listBody.contains(focusedRow) ? focusedRow.dataset.fileId : undefined;
		this.renderListContent();
		if (focusedFileId) {
			this.listBody.querySelector<HTMLElement>(`.nn-note-list-item[data-file-id="${focusedFileId}"]`)?.focus({ preventScroll: true });
		}
	}

	private renderListContent(): void {
		const { notes, searching } = this.visibleNotes();
		this.listTitle.textContent = this.collectionTitle();
		this.listCount.textContent = this.loaded ? n("{count} note", "{count} notes", notes.length) : "";

		if (!this.loaded) {
			this.listBody.replaceChildren(h("div", { class: "nn-list-loading", role: "status" }, h("span", { class: "nn-spinner", "aria-hidden": "true" })));
			return;
		}

		if (notes.length === 0) {
			this.listBody.replaceChildren(this.renderListEmptyState(searching));
			return;
		}

		// Search and "All notes" mix notebooks - show each row's notebook.
		const showLocation = searching || this.collection.kind === "all";
		const fragment = document.createDocumentFragment();
		for (const group of groupNotes(notes, this.settings.sortOrder, this.settings.groupByDate)) {
			const list = h("ul", { class: "nn-note-list", role: "list" });
			for (const note of group.notes) {
				list.appendChild(this.renderRow(note, showLocation));
			}
			fragment.appendChild(h("section", { class: "nn-list-group" }, group.label ? h("h2", { class: "nn-list-group__title", text: group.label }) : null, list));
		}
		this.listBody.replaceChildren(fragment);
	}

	private renderListEmptyState(searching: boolean): HTMLElement {
		if (searching) {
			return h(
				"div",
				{ class: "nn-empty-content nn-empty-content--compact nn-empty-list-hint" },
				h("div", { class: "nn-empty-content__icon" }, icon("search", 48)),
				h("h2", { class: "nn-empty-content__title", text: t("No results") }),
				h("p", { class: "nn-empty-content__text", text: t("Nothing matches \"{query}\".", { query: this.query.trim() }) }),
			);
		}
		if (this.collection.kind === "shared") {
			return h(
				"div",
				{ class: "nn-empty-content nn-empty-content--compact nn-empty-list-hint" },
				h("div", { class: "nn-empty-content__icon" }, icon("shared", 48)),
				h("h2", { class: "nn-empty-content__title", text: t("Nothing shared yet") }),
				h("p", { class: "nn-empty-content__text", text: t("Notes other people share with you will appear here.") }),
			);
		}
		const create = h("button", { type: "button", class: "nn-button nn-button--primary" }, icon("newNote"), h("span", { text: t("New note") }));
		create.addEventListener("click", () => void this.createNote());
		return h(
			"div",
			{ class: "nn-empty-content nn-empty-content--compact nn-empty-list-hint" },
			h("div", { class: "nn-empty-content__icon" }, icon("note", 48)),
			h("h2", { class: "nn-empty-content__title", text: t("No notes yet") }),
			h("p", { class: "nn-empty-content__text", text: t("Notes you create here are saved as files in your Nextcloud.") }),
			create,
		);
	}

	private renderRow(note: ListNote, showLocation: boolean): HTMLLIElement {
		const active = note.fileId === this.editor.fileId;
		const own = note.folder !== null;
		const li = h("li", {
			class: `nn-note-list-item${active ? " nn-active" : ""}${note.readOnly ? " nn-readonly" : ""}`,
			tabindex: 0,
			role: "button",
			"aria-current": active ? "true" : undefined,
			"data-file-id": note.fileId,
			title: note.sharedBy ? t("{title} — shared by {name}", { title: note.title, name: note.sharedBy }) : note.title,
		});

		const meta = h("div", { class: "nn-note-list-item__meta" }, h("span", { class: "nn-note-list-item__date", text: formatListDate(note.updatedAt) }));
		if (note.preview) {
			meta.appendChild(h("span", { class: "nn-note-list-item__preview", text: note.preview }));
		}

		let location: HTMLElement | null = null;
		if (note.fileId < 0) {
			location = h("div", { class: "nn-note-list-item__location nn-note-list-item__location--pending" }, icon("cloudSync", 14), h("span", { text: t("Waiting to sync") }));
		} else if (note.sharedBy) {
			location = h("div", { class: "nn-note-list-item__location" }, icon("shared", 14), h("span", { text: note.sharedBy }), note.readOnly ? h("span", { class: "nn-badge", text: t("View only") }) : null);
		} else if (showLocation && note.folder) {
			location = h("div", { class: "nn-note-list-item__location" }, icon("folder", 14), h("span", { text: notebookTrail(note.folder) }));
		}

		li.append(
			h(
				"div",
				{ class: "nn-note-list-item__body" },
				h("div", { class: "nn-note-list-item__title-row" }, note.pinned ? icon("pin", 14) : null, h("span", { class: "nn-note-list-item__title", text: note.title })),
				meta,
				location,
			),
		);

		li.addEventListener("click", () => this.openNote(note.fileId));
		li.addEventListener("keydown", (event) => {
			if ((event.key === "Enter" || event.key === " ") && event.target === li) {
				event.preventDefault();
				this.openNote(note.fileId);
			}
		});

		if (own) {
			const menuButton = iconButton("more", t("More actions for {name}", { name: note.title }), "nn-note-menu-btn");
			menuButton.setAttribute("aria-haspopup", "menu");
			menuButton.addEventListener("click", (event) => {
				event.stopPropagation();
				showMenu(menuButton, () => this.noteMenuEntries(note.fileId, false));
			});
			menuButton.addEventListener("keydown", (event) => event.stopPropagation());
			li.appendChild(menuButton);
			li.addEventListener("contextmenu", (event) => {
				event.preventDefault();
				showMenu(menuButton, () => this.noteMenuEntries(note.fileId, false));
			});

			li.draggable = true;
			li.addEventListener("dragstart", (event) => {
				event.dataTransfer?.setData(NOTE_DRAG_MIME_TYPE, String(note.fileId));
				if (event.dataTransfer) {
					event.dataTransfer.effectAllowed = "move";
				}
				this.root.classList.add("nn-app--dragging");
			});
			li.addEventListener("dragend", () => this.root.classList.remove("nn-app--dragging"));
		}
		return li;
	}

	/** Arrow keys move between rows, like a native list view. */
	private onListKeyDown(event: KeyboardEvent): void {
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
			return;
		}
		const rows = Array.from(this.listBody.querySelectorAll<HTMLElement>(".nn-note-list-item"));
		const index = rows.indexOf(document.activeElement as HTMLElement);
		if (index === -1) {
			return;
		}
		event.preventDefault();
		const next = rows[event.key === "ArrowDown" ? Math.min(rows.length - 1, index + 1) : Math.max(0, index - 1)];
		if (event.key === "ArrowUp" && index === 0) {
			this.searchInput.focus();
			return;
		}
		next?.focus();
		next?.scrollIntoView({ block: "nearest" });
		// Like Apple Notes, moving through the list shows each note -
		// debounced so holding the key doesn't open a collab session per row.
		clearTimeout(this.arrowOpenTimer);
		this.arrowOpenTimer = setTimeout(() => {
			if (next && document.activeElement === next) {
				this.openNote(Number(next.dataset.fileId), { keepFocus: true });
			}
		}, 250);
	}

	private markActiveRow(fileId: number | null): void {
		for (const row of this.listBody.querySelectorAll<HTMLElement>(".nn-note-list-item")) {
			const active = Number(row.dataset.fileId) === fileId;
			row.classList.toggle("nn-active", active);
			if (active) {
				row.setAttribute("aria-current", "true");
			} else {
				row.removeAttribute("aria-current");
			}
		}
	}

	private clearSearch(): void {
		this.searchInput.value = "";
		this.query = "";
		this.searchClear.hidden = true;
		this.renderNavigation();
		this.renderList();
	}

	/** Live-updates just the edited note's row while typing, without a
	 * server round-trip or a full list re-render (which would jump around).
	 * Only a local edit bumps the modified time - the initial sync on
	 * opening a note arrives through the same event and must not. */
	private onEdit(fileId: number, title: string, preview: string, local: boolean): void {
		const note = this.findNote(fileId);
		if (!note) {
			return;
		}
		if (!local && note.title === title && note.preview === preview) {
			return;
		}
		note.title = title;
		note.preview = preview;
		if (local) {
			note.updatedAt = Math.floor(Date.now() / 1000);
			this.freshlyCreated.delete(fileId);
			if (isDemoHost()) {
				reportDemoSummary(fileId, title, preview);
			}
		}
		document.title = `${title} - NextNotes`;
		const row = this.listBody.querySelector<HTMLElement>(`.nn-note-list-item[data-file-id="${fileId}"]`);
		if (!row) {
			return;
		}
		row.querySelector(".nn-note-list-item__title")!.textContent = title;
		row.querySelector(".nn-note-list-item__date")!.textContent = formatListDate(note.updatedAt);
		let previewEl = row.querySelector(".nn-note-list-item__preview");
		if (preview && !previewEl) {
			previewEl = h("span", { class: "nn-note-list-item__preview" });
			row.querySelector(".nn-note-list-item__meta")!.appendChild(previewEl);
		}
		if (previewEl) {
			previewEl.textContent = preview;
		}
		row.title = title;
		const menuButton = row.querySelector<HTMLButtonElement>(".nn-note-menu-btn");
		if (menuButton) {
			menuButton.title = t("More actions for {name}", { name: title });
			menuButton.setAttribute("aria-label", t("More actions for {name}", { name: title }));
		}
	}

	// --- Note actions -----------------------------------------------------

	private noteMenuEntries(fileId: number, fromEditor: boolean): MenuEntry[] {
		const note = this.findNote(fileId);
		if (!note) {
			return [];
		}
		const entries: MenuEntry[] = [];
		if (note.folder !== null) {
			entries.push({ label: note.pinned ? t("Unpin") : t("Pin to top"), icon: note.pinned ? "pinOff" : "pinOutline", onSelect: () => void this.togglePin(note) });
			if (!fromEditor) {
				entries.push({ label: t("Rename"), icon: "rename", onSelect: () => void this.renameNote(fileId) });
			}
			const targets = this.moveEntries(fileId);
			// Just the note's own notebook isn't anywhere to move to.
			if (targets.length > 1) {
				entries.push({ label: t("Move to…"), icon: "folderMove", submenu: () => targets });
			}
		}
		entries.push({ label: t("Share in Files…"), icon: "openExternal", onSelect: () => this.share(fileId) });
		if (note.folder !== null) {
			entries.push("separator", { label: t("Delete note"), icon: "delete", danger: true, onSelect: () => void this.deleteNote(fileId) });
		}
		return entries;
	}

	private moveEntries(fileId: number): MenuEntry[] {
		const note = this.findNote(fileId);
		return notebookTree(this.notebooks).map((row) => {
			const here = row.notebook.path === note?.folder;
			return {
				label: row.notebook.name,
				icon: "folder" as const,
				indent: row.depth,
				checked: here ? true : undefined,
				onSelect: () => {
					if (!here) {
						void this.moveNote(fileId, row.notebook.path);
					}
				},
			};
		});
	}

	private openNote(fileId: number, options: { history?: "push" | "replace" | "none"; keepFocus?: boolean; focusEditor?: boolean; afterOpen?: () => void } = {}): void {
		const mode = options.history ?? "push";
		if (mode !== "none" && location.hash !== noteHash(fileId)) {
			if (mode === "push") {
				history.pushState(null, "", noteHash(fileId));
			} else {
				history.replaceState(null, "", noteHash(fileId));
			}
		}
		this.root.classList.add("nn-app--show-editor");
		if (this.editor.fileId === fileId) {
			return;
		}
		this.discardIfEmpty(this.editor.fileId);
		this.markActiveRow(fileId);
		// An id that isn't in any of the user's lists (stale link, deleted
		// or unshared note) would otherwise sit on "Opening note…" until the
		// sync timeout - the collab token request just keeps failing. The
		// lists may just be stale (created on another device, newly shared),
		// so re-check against fresh ones before giving up.
		if (this.loaded && !this.findNote(fileId) && isOnline()) {
			void this.refresh().then(() => {
				if (this.findNote(fileId)) {
					this.openNote(fileId, { ...options, history: "none" });
				} else if (location.hash === noteHash(fileId)) {
					this.editor.showNotFound(fileId);
				}
			});
			return;
		}
		void this.editor.open(fileId).then(() => {
			if (this.editor.fileId !== fileId) {
				return;
			}
			if (options.afterOpen) {
				options.afterOpen();
			} else if (options.keepFocus) {
				this.listBody.querySelector<HTMLElement>(`.nn-note-list-item[data-file-id="${fileId}"]`)?.focus({ preventScroll: true });
			} else if (options.focusEditor && !this.editor.editor?.isFocused) {
				this.editor.focusEnd();
			}
		});
	}

	private closeNote(options: { history?: boolean } = {}): void {
		this.discardIfEmpty(this.editor.fileId);
		this.editor.reset();
		this.root.classList.remove("nn-app--show-editor");
		if (options.history !== false && location.hash) {
			history.replaceState(null, "", location.pathname + location.search);
		}
		document.title = "NextNotes";
		this.markActiveRow(null);
	}

	/** Back/Forward (and the initial load) - the URL hash is the source of truth. */
	private openFromHash(): void {
		const match = /^#note-(-?\d+)$/.exec(location.hash);
		if (match) {
			if (Number(match[1]) !== this.editor.fileId || !this.root.classList.contains("nn-app--show-editor")) {
				this.openNote(Number(match[1]), { history: "none" });
			}
		} else if (this.editor.fileId !== null) {
			this.closeNote({ history: false });
		}
	}

	/** A note created here and left without typing anything is removed
	 * again when the user moves on, instead of piling up "Untitled note"s. */
	private discardIfEmpty(fileId: number | null): void {
		if (fileId === null || !this.freshlyCreated.has(fileId)) {
			return;
		}
		this.freshlyCreated.delete(fileId);
		const editor = this.editor.fileId === fileId ? this.editor.editor : null;
		if (editor && editor.getText().trim() !== "") {
			return;
		}
		this.notes = this.notes.filter((note) => note.fileId !== fileId);
		this.removed.add(fileId);
		if (fileId < 0) {
			// Never reached the server - just forget it.
			void outbox.dropForNote(fileId).then(() => this.countPending());
			void deleteLocalCopy(fileId);
			this.renderNavigation();
			this.renderList();
			void this.saveSnapshot();
			return;
		}
		void this.perform({ kind: "deleteNote", fileId }, () => notesApi.delete(fileId)).finally(() => {
			this.renderNavigation();
			this.renderList();
		});
	}

	/** `files` (dropped onto the list or an empty editor) become the new
	 * note's content, titled after the first file. */
	private async createNote(path = this.targetNotebookPath(), files: File[] = []): Promise<void> {
		try {
			// Creating a second note while the first is still empty just
			// reuses the empty one.
			const pending = [...this.freshlyCreated].find((id) => id === this.editor.fileId && this.findNote(id)?.folder === path);
			if (pending !== undefined && this.editor.editor?.getText().trim() === "") {
				if (files.length > 0) {
					this.fillNoteWithFiles(files);
				} else {
					this.editor.focusEnd();
				}
				return;
			}
			const created = await this.createNoteRecord(path);
			if (!created) {
				return;
			}
			if (this.collection.kind === "shared" || (this.collection.kind === "notebook" && this.collection.path !== path)) {
				this.collection = path === DEFAULT_NOTEBOOK_PATH ? { kind: "all" } : { kind: "notebook", path };
			}
			if (this.query) {
				this.clearSearch();
			}
			this.notes.unshift({ fileId: created.fileId, title: t("New note"), preview: "", folder: path, updatedAt: Math.floor(Date.now() / 1000), pinned: false, sharedBy: null, readOnly: false });
			void this.saveSnapshot();
			this.setNavOpen(false);
			this.renderNavigation();
			this.renderList();
			if (files.length > 0) {
				this.openNote(created.fileId, { afterOpen: () => this.fillNoteWithFiles(files) });
				return;
			}
			this.freshlyCreated.add(created.fileId);
			// Focus once the note has synced, so the user can type right away.
			this.openNote(created.fileId, { focusEditor: true });
		} catch {
			showToast(t("Couldn't create a new note."), "error");
		}
	}

	/** Creates the note on the server, or - offline - as a local note with a
	 * temporary id that the outbox creates on the server later. */
	private async createNoteRecord(path: string): Promise<{ fileId: number } | null> {
		if (isOnline()) {
			// On a slow connection, don't keep the user waiting for the
			// server: a local note works the same and is created there later.
			const request = notesApi.create(path);
			const outcome = await Promise.race([
				request.then(
					(note) => ({ note }),
					(error: unknown) => ({ error }),
				),
				new Promise<null>((resolve) => setTimeout(() => resolve(null), CREATE_NOTE_PATIENCE_MS)),
			]);
			if (outcome && "note" in outcome) {
				return outcome.note;
			}
			if (outcome && !isNetworkError(outcome.error)) {
				throw outcome.error;
			}
			if (!outcome) {
				// The local note replaces it - remove the server's if it arrives
				// after all, and since the server is reachable, sync the local one.
				void request.then(
					(note) => {
						this.removed.add(note.fileId);
						this.notes = this.notes.filter((candidate) => candidate.fileId !== note.fileId);
						void this.perform({ kind: "deleteNote", fileId: note.fileId }, () => notesApi.delete(note.fileId)).then(() => this.flushOutbox());
					},
					() => undefined,
				);
			}
		}
		const tempId = newTempFileId();
		await outbox.enqueue({ kind: "createNote", tempId, path });
		await this.countPending();
		return { fileId: tempId };
	}

	private fillNoteWithFiles(files: File[]): void {
		const fileId = this.editor.fileId;
		const editor = this.editor.editor;
		if (fileId === null || !editor) {
			return;
		}
		this.freshlyCreated.delete(fileId);
		const title = files[0].name.replace(/\.[^.]+$/, "") || t("Dropped files");
		editor.chain().focus("end").insertContent(title).run();
		this.editor.addFilesAtEnd(files);
	}

	private async renameNote(fileId: number): Promise<void> {
		if (this.editor.fileId !== fileId) {
			this.openNote(fileId);
		}
		// Wait until the note's content is there to select.
		for (let attempt = 0; attempt < 150 && !(this.editor.fileId === fileId && this.editor.editor?.isEditable); attempt += 1) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		if (this.editor.fileId === fileId) {
			this.editor.selectTitle();
		}
	}

	private async togglePin(note: ListNote): Promise<void> {
		const pinned = !note.pinned;
		note.pinned = pinned;
		this.renderList();
		this.editor.refreshMeta();
		const outcome = await this.perform({ kind: "pinNote", fileId: note.fileId, pinned }, () => notesApi.pin(note.fileId, pinned));
		if (!outcome.ok) {
			note.pinned = !pinned;
			this.renderList();
			this.editor.refreshMeta();
			showToast(t("Couldn't update the pin."), "error");
		}
	}

	private async moveNote(fileId: number, folder: string): Promise<void> {
		const note = this.findNote(fileId);
		if (!note || note.folder === folder) {
			return;
		}
		const outcome = await this.perform({ kind: "moveNote", fileId, folder }, () => notesApi.move(fileId, folder));
		if (outcome.ok) {
			note.folder = folder;
			showToast(t("Moved to {notebook}", { notebook: notebookTrail(folder) }));
		} else {
			const error = outcome.error;
			showToast(error instanceof Error && error.message.includes("409") ? t("A note with the same file name already exists there.") : t("Couldn't move the note."), "error");
		}
		this.renderNavigation();
		this.renderList();
		this.editor.refreshMeta();
		if (!outcome.queued) {
			await this.refresh();
		}
	}

	private async deleteNote(fileId: number): Promise<void> {
		const note = this.findNote(fileId);
		const confirmed = await confirmDialog({
			title: note ? t("Delete \"{name}\"?", { name: note.title }) : t("Delete this note?"),
			message: t("The note will be moved to the trash. You can restore it from the Files app's Deleted files."),
			confirmLabel: t("Delete note"),
			danger: true,
		});
		if (!confirmed) {
			return;
		}
		if (fileId < 0) {
			await outbox.dropForNote(fileId);
			await deleteLocalCopy(fileId);
			await this.countPending();
		} else {
			const outcome = await this.perform({ kind: "deleteNote", fileId }, () => notesApi.delete(fileId));
			if (!outcome.ok) {
				showToast(t("Couldn't delete the note."), "error");
				return;
			}
		}
		this.notes = this.notes.filter((candidate) => candidate.fileId !== fileId);
		this.removed.add(fileId);
		void this.saveSnapshot();
		if (this.editor.fileId === fileId) {
			this.closeNote();
		}
		this.renderNavigation();
		this.renderList();
		if (isOnline()) {
			void this.refresh();
		}
	}

	/** Opens the note in Files with its sharing sidebar - /apps/files/f/{id}
	 * alone redirects to the generic list, Files needs the `dir` hint too. */
	private share(fileId: number): void {
		const dir = this.findNote(fileId)?.folder ?? DEFAULT_NOTEBOOK_PATH;
		// In the native app this opens the server's Files page in the browser.
		openExternal(`${serverPageUrl(`/apps/files/files/${fileId}`)}?dir=${encodeURIComponent(dir)}&opendetails=true`);
	}

	/** Files dropped onto the note list become a new note in the notebook
	 * being viewed (Evernote does the same). */
	private setupListFileDrop(): void {
		let depth = 0;
		const setActive = (active: boolean) => this.listPane.classList.toggle("nn-list-pane--drop-target", active);
		this.listPane.addEventListener("dragenter", (event) => {
			if (isFileDrag(event) && this.collection.kind !== "shared") {
				depth += 1;
				setActive(true);
			}
		});
		this.listPane.addEventListener("dragleave", (event) => {
			if (isFileDrag(event)) {
				depth = Math.max(0, depth - 1);
				if (depth === 0) {
					setActive(false);
				}
			}
		});
		this.listPane.addEventListener("dragover", (event) => {
			if (isFileDrag(event) && event.dataTransfer) {
				event.preventDefault();
				// "Shared with me" isn't a place a new note can be created in.
				event.dataTransfer.dropEffect = this.collection.kind === "shared" ? "none" : "copy";
			}
		});
		this.listPane.addEventListener("drop", (event) => {
			depth = 0;
			setActive(false);
			const files = Array.from(event.dataTransfer?.files ?? []);
			if (!isFileDrag(event) || files.length === 0) {
				return;
			}
			event.preventDefault();
			if (this.collection.kind !== "shared") {
				void this.createNote(this.targetNotebookPath(), files);
			}
		});
		window.addEventListener("dragend", () => {
			depth = 0;
			setActive(false);
		});
	}

	// --- Layout ---------------------------------------------------------

	/** Drag-resizable boundary between the note list and the editor,
	 * persisted per device. */
	private setupListResize(handle: HTMLElement): void {
		const stored = Number(localStorage.getItem(LIST_WIDTH_STORAGE_KEY));
		if (stored) {
			this.listPane.style.setProperty("--nn-list-width", `${clamp(stored)}px`);
		}
		handle.addEventListener("pointerdown", (event) => {
			event.preventDefault();
			const startX = event.clientX;
			const startWidth = this.listPane.getBoundingClientRect().width;
			handle.setPointerCapture(event.pointerId);
			handle.classList.add("nn-active");
			const onMove = (moveEvent: PointerEvent) => {
				this.listPane.style.setProperty("--nn-list-width", `${clamp(startWidth + moveEvent.clientX - startX)}px`);
			};
			const onUp = () => {
				handle.classList.remove("nn-active");
				handle.removeEventListener("pointermove", onMove);
				try {
					localStorage.setItem(LIST_WIDTH_STORAGE_KEY, String(Math.round(this.listPane.getBoundingClientRect().width)));
				} catch {
					// per-device convenience only
				}
			};
			handle.addEventListener("pointermove", onMove);
			handle.addEventListener("pointerup", onUp, { once: true });
		});

		function clamp(width: number): number {
			return Math.min(LIST_MAX_WIDTH, Math.max(LIST_MIN_WIDTH, Math.round(width)));
		}
	}
}
