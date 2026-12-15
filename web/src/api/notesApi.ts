import { ocsFetch } from "./ocsClient";

export interface NoteSummary {
	id: number;
	fileId: number;
	title: string | null;
	excerpt: string | null;
	pinned: boolean;
	color: string | null;
	/** Which notebook (= folder) this note lives in, e.g. "/Notes" or "/Notes/Personal". See notebooksApi.ts. */
	folder: string;
	hasCollab: boolean;
	sortOrder: number;
	updatedAt: number;
}

export interface NoteDetail {
	fileId: number;
	content: Record<string, unknown>;
	meta: Record<string, unknown>;
}

export interface SharedNoteSummary {
	fileId: number;
	title: string | null;
	excerpt: string | null;
	updatedAt: number;
	ownerUid: string;
	ownerDisplayName: string;
	permission: "read" | "write";
}

export const notesApi = {
	list(): Promise<NoteSummary[]> {
		return ocsFetch<NoteSummary[]>("/notes");
	},

	/** Notes owned by someone else but shared with the current user - a
	 * separate list from list(), see NoteApiController::sharedWithMe(). */
	listSharedWithMe(): Promise<SharedNoteSummary[]> {
		return ocsFetch<SharedNoteSummary[]>("/notes/shared-with-me");
	},

	/** `initial` creates the note with an existing document - one written
	 * offline - whose Yjs history becomes the note's crdt.bin (see
	 * NoteApiController::create()). */
	create(path = "/Notes", title = "Untitled note", initial?: { contentJson: unknown; crdtBase64: string }): Promise<NoteSummary> {
		const body = new URLSearchParams({ path, title });
		if (initial) {
			body.set("contentJson", JSON.stringify(initial.contentJson));
			body.set("crdtBase64", initial.crdtBase64);
		}
		// A note written offline can carry a sizeable history - give it time
		// rather than risk a timeout after the server already created it.
		return ocsFetch<NoteSummary>("/notes", { method: "POST", body }, initial ? 120_000 : undefined);
	},

	/** The note's Yjs history as stored on the server (null if the note was
	 * never opened in the editor) - for keeping an offline copy. */
	state(fileId: number): Promise<{ fileId: number; crdtBase64: string | null; updatedAt: number }> {
		return ocsFetch(`/notes/${fileId}/state`);
	},

	show(fileId: number): Promise<NoteDetail> {
		return ocsFetch<NoteDetail>(`/notes/${fileId}`);
	},

	/** Moves the note to the user's Nextcloud trash bin (recoverable there), like any other file delete. */
	delete(fileId: number): Promise<void> {
		return ocsFetch<void>(`/notes/${fileId}`, { method: "DELETE" });
	},

	/** Pins/unpins the note to the top of its lists (index state only - see NoteApiController::pin()). */
	pin(fileId: number, pinned: boolean): Promise<{ fileId: number; pinned: boolean }> {
		return ocsFetch<{ fileId: number; pinned: boolean }>(`/notes/${fileId}/pin`, {
			method: "PUT",
			body: new URLSearchParams({ pinned: pinned ? "1" : "0" }),
		});
	},

	/** Moves the note to a different notebook - `folder` must be "/Notes"
	 * or a direct child of it, matching how every notebook path in this
	 * app is shaped (see NoteApiController::move()). */
	move(fileId: number, folder: string): Promise<{ fileId: number; folder: string }> {
		return ocsFetch<{ fileId: number; folder: string }>(`/notes/${fileId}/move`, {
			method: "PUT",
			body: new URLSearchParams({ folder }),
		});
	},
};
