import fs from "node:fs";
import type { ImapFlow } from "imapflow";
import { convertNote, withUploadUrls } from "./convert.js";
import { NextNotesClient, TooLargeError } from "./nextcloudApi.js";
import { readNotes, type NoteFolder } from "./imapSource.js";
import { formatSize } from "./analyze.js";

export interface ImportOptions {
	folders: NoteFolder[];
	/** Notebook the Apple folder "Notes" maps to; its subfolders become notebooks inside it. */
	targetRoot: string;
	dryRun: boolean;
	/** Remembers imported notes (Apple id → NextNotes file id), so a rerun skips them. */
	statePath: string;
}

interface ImportState {
	imported: Record<string, { fileId: number; folder: string; at: string }>;
}

/**
 * "Notes" → targetRoot, "Notes/NDR/abgeschlossen" → targetRoot/NDR/abgeschlossen;
 * a folder outside "Notes" (e.g. "Archive") → targetRoot/Archive.
 */
export function notebookFor(folderName: string, targetRoot: string): string {
	const parts = folderName.split("/");
	const rest = parts[0].toLowerCase() === "notes" ? parts.slice(1) : parts;
	return [targetRoot.replace(/\/$/, ""), ...rest].join("/");
}

export async function importNotes(imap: ImapFlow, nextnotes: NextNotesClient | null, options: ImportOptions): Promise<void> {
	const state = readState(options.statePath);
	const seen = new Set<string>();
	const totals = { imported: 0, skipped: 0, failed: 0, files: 0 };
	// Same title in two different folders (with different Apple ids): likely
	// an older copy, e.g. in "Sent" or "Archive" - reported, not skipped.
	const titleFolders = new Map<string, Set<string>>();

	for (const folder of options.folders) {
		const notebook = notebookFor(folder.name, options.targetRoot);
		console.log(`\n${folder.name} → ${notebook} (${folder.noteCount} notes)`);
		if (!options.dryRun && nextnotes) {
			await nextnotes.ensureNotebook(notebook);
		}
		for await (const note of readNotes(imap, folder)) {
			const title = firstLine(note.mail.subject);
			if (state.imported[note.id] || seen.has(note.id)) {
				totals.skipped += 1;
				console.log(`  = ${title} (already imported)`);
				continue;
			}
			seen.add(note.id);
			const titleKey = title.toLowerCase();
			titleFolders.set(titleKey, (titleFolders.get(titleKey) ?? new Set()).add(folder.name));
			const converted = convertNote(note.mail);
			const files = converted.uploads.map((u) => `${u.filename} (${formatSize(u.data.length)})`);
			const label = `${title}${files.length > 0 ? ` + ${files.join(", ")}` : ""}`;
			if (options.dryRun || !nextnotes) {
				totals.imported += 1;
				totals.files += files.length;
				console.log(`  + ${label}`);
				continue;
			}

			let fileId: number | null = null;
			try {
				fileId = await nextnotes.createNote(notebook);
				const urls: string[] = [];
				for (const upload of converted.uploads) {
					urls.push(await nextnotes.upload(fileId, upload));
				}
				await nextnotes.setContent(fileId, withUploadUrls(converted.doc, urls), converted);
				state.imported[note.id] = { fileId, folder: folder.name, at: new Date().toISOString() };
				writeState(options.statePath, state);
				totals.imported += 1;
				totals.files += files.length;
				console.log(`  + ${label}`);
			} catch (error) {
				totals.failed += 1;
				if (fileId !== null) {
					await nextnotes.deleteNote(fileId).catch(() => undefined);
				}
				const reason =
					error instanceof TooLargeError
						? `"${error.filename}" is ${formatSize(error.size)}, the server accepts ${error.maxBytes ? `up to ${formatSize(error.maxBytes)}` : "less"} per file`
						: error instanceof Error
							? error.message
							: String(error);
				console.log(`  ! ${title}: not imported - ${reason}`);
			}
		}
	}

	const duplicates = [...titleFolders].filter(([, folders]) => folders.size > 1);
	if (duplicates.length > 0) {
		console.log(`\nPossible duplicates - ${duplicates.length} titles occur in more than one selected folder:`);
		for (const [title, folders] of duplicates.slice(0, 30)) {
			console.log(`  ${title}: ${[...folders].join(", ")}`);
		}
		if (duplicates.length > 30) {
			console.log(`  … and ${duplicates.length - 30} more`);
		}
	}

	const verb = options.dryRun ? "would be imported" : "imported";
	console.log(`\n${totals.imported} notes ${verb} (${totals.files} images/files), ${totals.skipped} skipped as already imported, ${totals.failed} failed.`);
	if (options.dryRun) {
		console.log("Dry run - nothing was changed. Run again without --dry-run to import.");
	} else if (totals.failed > 0) {
		console.log("Failed notes were not created; fix the cause and run again - imported notes are skipped.");
	}
}

function firstLine(subject: string | undefined): string {
	return (subject ?? "").split(/\r?\n/)[0].trim() || "(untitled)";
}

function readState(statePath: string): ImportState {
	try {
		return JSON.parse(fs.readFileSync(statePath, "utf8")) as ImportState;
	} catch {
		return { imported: {} };
	}
}

function writeState(statePath: string, state: ImportState): void {
	fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}
