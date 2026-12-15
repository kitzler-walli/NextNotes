import type { JSONContent } from "@tiptap/core";
import type { NoteSummary, SharedNoteSummary } from "../api/notesApi";
import type { Notebook } from "../api/notebooksApi";
import { t, locale } from "../i18n";

export const DEFAULT_NOTEBOOK_PATH = "/Notes";

/** What the middle column is currently listing. */
export type Collection = { kind: "all" } | { kind: "shared" } | { kind: "notebook"; path: string };

/** One row in the note list - own and shared notes normalized to one shape. */
export interface ListNote {
	fileId: number;
	title: string;
	/** Body text after the title line, for the two-line preview. */
	preview: string;
	updatedAt: number;
	pinned: boolean;
	/** Only set for own notes. */
	folder: string | null;
	/** Only set for notes shared with the current user. */
	sharedBy: string | null;
	readOnly: boolean;
}

export function isSameCollection(a: Collection, b: Collection): boolean {
	return a.kind === b.kind && (a.kind !== "notebook" || a.path === (b as { path: string }).path);
}

export function notebookName(path: string, notebooks: Notebook[]): string {
	return notebooks.find((notebook) => notebook.path === path)?.name ?? path.split("/").filter(Boolean).pop() ?? path;
}

/** "Work › Clients" for /Notes/Work/Clients - where a note lives, for rows
 * that mix notebooks (All notes, search). The default notebook is "Notes". */
export function notebookTrail(path: string): string {
	if (path === DEFAULT_NOTEBOOK_PATH || !isWithinNotebook(path, DEFAULT_NOTEBOOK_PATH)) {
		return path.split("/").filter(Boolean).pop() ?? path;
	}
	return path.slice(DEFAULT_NOTEBOOK_PATH.length + 1).split("/").join(" › ");
}

/** True for `path` itself and anything nested inside it. */
export function isWithinNotebook(path: string, ancestor: string): boolean {
	return path === ancestor || path.startsWith(`${ancestor}/`);
}

export function parentNotebookPath(path: string): string {
	return path.slice(0, path.lastIndexOf("/")) || "/";
}

/** `path` with its `from` prefix replaced by `to` (a renamed or moved
 * notebook), or unchanged when it isn't inside `from`. */
export function rebaseNotebookPath(path: string, from: string, to: string): string {
	return isWithinNotebook(path, from) ? to + path.slice(from.length) : path;
}

export interface NotebookTreeRow {
	notebook: Notebook;
	/** 0 for the default notebook and the notebooks directly in it. */
	depth: number;
	hasChildren: boolean;
}

/**
 * The notebooks as a depth-first tree, siblings by name. The default
 * notebook comes first and its direct children sit beside it at the top
 * level (like Apple Notes' "Notes" folder), so the common case of a few
 * plain notebooks isn't indented. A notebook whose parent isn't known is
 * shown at the top level rather than hidden.
 */
export function notebookTree(notebooks: Notebook[]): NotebookTreeRow[] {
	const known = new Set(notebooks.map((notebook) => notebook.path));
	const children = new Map<string, Notebook[]>();
	for (const notebook of notebooks) {
		if (notebook.path === DEFAULT_NOTEBOOK_PATH) {
			continue;
		}
		const parent = notebook.parent && known.has(notebook.parent) ? notebook.parent : DEFAULT_NOTEBOOK_PATH;
		children.set(parent, [...(children.get(parent) ?? []), notebook]);
	}
	const rows: NotebookTreeRow[] = [];
	const visit = (parent: string, depth: number) => {
		const siblings = (children.get(parent) ?? []).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
		for (const notebook of siblings) {
			rows.push({ notebook, depth, hasChildren: children.has(notebook.path) });
			visit(notebook.path, depth + 1);
		}
	};
	const root = notebooks.find((notebook) => notebook.path === DEFAULT_NOTEBOOK_PATH);
	if (root) {
		rows.push({ notebook: root, depth: 0, hasChildren: false });
	}
	visit(DEFAULT_NOTEBOOK_PATH, 0);
	return rows;
}

/** The server's excerpt is the first 200 chars of the whole note, title
 * line included (see DocumentTextExtractor.php) - strip the title so the
 * preview line shows what comes *after* it, like Apple Notes/Evernote. */
function previewFromExcerpt(title: string, excerpt: string | null): string {
	let text = (excerpt ?? "").trim();
	if (text.startsWith(title)) {
		text = text.slice(title.length);
	}
	return text.replace(/\s+/g, " ").trim();
}

/** What the server calls a note without any text (DocumentTextExtractor.php). */
const UNTITLED = "Untitled note";

/** A note's title as shown: the server's "Untitled note" in the user's language. */
function displayTitle(title: string): string {
	return title === UNTITLED ? t("Untitled note") : title;
}

export function toListNote(note: NoteSummary): ListNote {
	const title = note.title?.trim() || UNTITLED;
	return {
		fileId: note.fileId,
		title: displayTitle(title),
		preview: previewFromExcerpt(title, note.excerpt),
		updatedAt: note.updatedAt,
		pinned: note.pinned,
		folder: note.folder,
		sharedBy: null,
		readOnly: false,
	};
}

export function sharedToListNote(note: SharedNoteSummary): ListNote {
	const title = note.title?.trim() || UNTITLED;
	return {
		fileId: note.fileId,
		title: displayTitle(title),
		preview: previewFromExcerpt(title, note.excerpt),
		updatedAt: note.updatedAt,
		pinned: false,
		folder: null,
		sharedBy: note.ownerDisplayName,
		readOnly: note.permission === "read",
	};
}

/** Mirrors DocumentTextExtractor.php client-side, for optimistic list
 * updates while typing - the server-derived values remain the source of
 * truth on the next refresh. */
export function extractTitleAndPreview(json: JSONContent): { title: string; preview: string } {
	function collectText(node: JSONContent): string {
		let out = node.type === "text" ? (node.text ?? "") : "";
		for (const child of node.content ?? []) {
			out += collectText(child);
		}
		if (node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock") {
			out += "\n";
		}
		return out;
	}
	const text = collectText(json).trim();
	const newline = text.indexOf("\n");
	const title = (newline === -1 ? text : text.slice(0, newline)).trim() || t("Untitled note");
	const rest = newline === -1 ? "" : text.slice(newline + 1);
	return { title, preview: rest.slice(0, 200).replace(/\s+/g, " ").trim() };
}

export type SortOrder = "modified" | "title";

export interface NoteGroup {
	label: string | null;
	notes: ListNote[];
}

function startOfDay(date: Date): number {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Apple Notes-style sections: Pinned first, then (when sorted by date)
 * Today / Yesterday / Previous 7 Days / Previous 30 Days / month / year. */
export function groupNotes(notes: ListNote[], sort: SortOrder, groupByDate: boolean, now = new Date()): NoteGroup[] {
	const sorted = [...notes].sort((a, b) => (sort === "title" ? a.title.localeCompare(b.title, locale(), { sensitivity: "base" }) : b.updatedAt - a.updatedAt));
	const pinned = sorted.filter((note) => note.pinned);
	const rest = sorted.filter((note) => !note.pinned);
	const groups: NoteGroup[] = [];
	if (pinned.length > 0) {
		groups.push({ label: t("Pinned"), notes: pinned });
	}
	if (sort === "title" || !groupByDate) {
		if (rest.length > 0) {
			groups.push({ label: pinned.length > 0 ? t("Notes") : null, notes: rest });
		}
		return groups;
	}

	const today = startOfDay(now);
	const day = 24 * 60 * 60 * 1000;
	const buckets = new Map<string, ListNote[]>();
	for (const note of rest) {
		const time = note.updatedAt * 1000;
		const date = new Date(time);
		let label: string;
		if (time >= today) {
			label = t("Today");
		} else if (time >= today - day) {
			label = t("Yesterday");
		} else if (time >= today - 7 * day) {
			label = t("Previous 7 Days");
		} else if (time >= today - 30 * day) {
			label = t("Previous 30 Days");
		} else if (date.getFullYear() === now.getFullYear()) {
			label = date.toLocaleDateString(locale(), { month: "long" });
		} else {
			label = String(date.getFullYear());
		}
		const bucket = buckets.get(label);
		if (bucket) {
			bucket.push(note);
		} else {
			buckets.set(label, [note]);
		}
	}
	for (const [label, bucketNotes] of buckets) {
		groups.push({ label, notes: bucketNotes });
	}
	return groups;
}

/** Short list-row timestamp: time today, weekday this week, date otherwise. */
export function formatListDate(unixSeconds: number, now = new Date()): string {
	if (!unixSeconds) {
		return "";
	}
	const date = new Date(unixSeconds * 1000);
	const today = startOfDay(now);
	const time = date.getTime();
	if (time >= today) {
		return date.toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });
	}
	if (time >= today - 24 * 60 * 60 * 1000) {
		return t("Yesterday");
	}
	if (time >= today - 6 * 24 * 60 * 60 * 1000) {
		return date.toLocaleDateString(locale(), { weekday: "long" });
	}
	return date.toLocaleDateString(locale(), date.getFullYear() === now.getFullYear() ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

/** Long form for the header above a note, e.g. "28 September 2026 at 10:21". */
export function formatLongDate(unixSeconds: number): string {
	if (!unixSeconds) {
		return "";
	}
	return new Date(unixSeconds * 1000).toLocaleString(locale(), { dateStyle: "long", timeStyle: "short" });
}

export function matchesQuery(note: ListNote, query: string): boolean {
	const needle = query.trim().toLocaleLowerCase();
	if (!needle) {
		return true;
	}
	return note.title.toLocaleLowerCase().includes(needle) || note.preview.toLocaleLowerCase().includes(needle);
}
