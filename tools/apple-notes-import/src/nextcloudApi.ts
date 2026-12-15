import { getSchema, type JSONContent } from "@tiptap/core";
import * as Y from "yjs";
import { prosemirrorJSONToYDoc } from "y-prosemirror";
import { createExtensions, YJS_CONTENT_FIELD } from "@nextnotes/shared";
import type { Upload } from "./convert.js";

const schema = getSchema(createExtensions());

export interface NextcloudOptions {
	/** e.g. https://cloud.example.com */
	url: string;
	user: string;
	/** An app password (Personal settings → Security) is best. */
	password: string;
}

/** The server refused a file for its size (PHP's upload limits). */
export class TooLargeError extends Error {
	constructor(
		readonly filename: string,
		readonly size: number,
		readonly maxBytes: number | null,
	) {
		super(`"${filename}" is too large for the server`);
	}
}

/** The few NextNotes OCS endpoints the import needs. */
export class NextNotesClient {
	private readonly base: string;
	private readonly auth: string;

	constructor(options: NextcloudOptions) {
		this.base = `${options.url.replace(/\/$/, "")}/ocs/v2.php/apps/nextnotes/api/v1`;
		this.auth = "Basic " + Buffer.from(`${options.user}:${options.password}`).toString("base64");
	}

	private async request(method: string, path: string, body?: FormData | URLSearchParams): Promise<Response> {
		return fetch(`${this.base}${path}${path.includes("?") ? "&" : "?"}format=json`, {
			method,
			headers: { Authorization: this.auth, "OCS-APIRequest": "true", Accept: "application/json" },
			body,
		});
	}

	private async json<T>(res: Response, what: string): Promise<T> {
		if (!res.ok) {
			const text = await res.text().catch(() => "");
			throw new Error(`${what} failed: HTTP ${res.status} ${text.slice(0, 200)}`);
		}
		return ((await res.json()) as { ocs: { data: T } }).ocs.data;
	}

	/** Checks the credentials and that NextNotes is installed. */
	async notebooks(): Promise<{ path: string }[]> {
		return this.json(await this.request("GET", "/notebooks"), "Listing notebooks");
	}

	/** Creates the notebook and its parents as needed ("/Notes/A/B"); existing ones are fine. */
	async ensureNotebook(path: string): Promise<void> {
		const parts = path.split("/").filter(Boolean);
		let parent = `/${parts[0]}`;
		for (const name of parts.slice(1)) {
			const res = await this.request("POST", "/notebooks", new URLSearchParams({ name, parent }));
			if (!res.ok && res.status !== 409) {
				await this.json(res, `Creating notebook "${parent}/${name}"`);
			}
			parent = `${parent}/${name}`;
		}
	}

	async createNote(path: string): Promise<number> {
		const note = await this.json<{ fileId: number }>(await this.request("POST", "/notes", new URLSearchParams({ path, title: "Imported note" })), "Creating a note");
		return note.fileId;
	}

	/** Uploads an image or file into the note; returns the URL the note refers to it by. */
	async upload(fileId: number, upload: Upload): Promise<string> {
		const form = new FormData();
		form.append("kind", upload.kind);
		form.append("file", new Blob([upload.data], { type: upload.mimeType }), upload.filename);
		const res = await this.request("POST", `/notes/${fileId}/assets`, form);
		if (res.status === 413) {
			const body = (await res.json().catch(() => null)) as { ocs?: { data?: { maxBytes?: number | null } } } | null;
			throw new TooLargeError(upload.filename, upload.data.length, body?.ocs?.data?.maxBytes ?? null);
		}
		const { url } = await this.json<{ url?: string }>(res, `Uploading "${upload.filename}"`);
		if (!url) {
			throw new Error("The server's NextNotes is too old for importing (no asset URL returned) - update it first.");
		}
		return url;
	}

	/**
	 * Sets the note's content with its Yjs state, built here from the same
	 * schema the sync server uses - so the server never has to seed it
	 * (overlapping seeds duplicate the content, see NoteApiController::importContent).
	 */
	async setContent(fileId: number, doc: JSONContent, dates: { createdAt?: Date; modifiedAt?: Date }): Promise<{ title: string }> {
		const crdt = Y.encodeStateAsUpdate(prosemirrorJSONToYDoc(schema, doc, YJS_CONTENT_FIELD));
		const params = new URLSearchParams({ contentJson: JSON.stringify(doc), crdtBase64: Buffer.from(crdt).toString("base64") });
		if (dates.modifiedAt) {
			params.set("modifiedAt", String(Math.floor(dates.modifiedAt.getTime() / 1000)));
		}
		if (dates.createdAt) {
			params.set("createdAt", String(Math.floor(dates.createdAt.getTime() / 1000)));
		}
		return this.json(await this.request("PUT", `/notes/${fileId}/imported-content`, params), "Setting the note's content");
	}

	async deleteNote(fileId: number): Promise<void> {
		await this.request("DELETE", `/notes/${fileId}`);
	}
}
