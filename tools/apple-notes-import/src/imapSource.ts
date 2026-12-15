import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";

export interface ImapOptions {
	host: string;
	port: number;
	user: string;
	password: string;
	/** TLS from the start (993) - otherwise STARTTLS when offered (143). */
	secure: boolean;
	/** Accept a self-signed certificate (typical for a server on the local network). */
	insecure: boolean;
}

export interface NoteFolder {
	path: string;
	/** Display path with "/" as separator, whatever the server uses. */
	name: string;
	noteCount: number;
}

export interface AppleNote {
	folder: NoteFolder;
	uid: number;
	/** Apple's own id for the note (X-Universally-Unique-Identifier), or the Message-ID. */
	id: string;
	mail: ParsedMail;
	raw: Buffer;
}

/** Apple Notes marks each note stored on IMAP with this header. */
const NOTE_HEADER = "x-uniform-type-identifier";
const NOTE_TYPE = "com.apple.mail-note";

export async function connect(options: ImapOptions): Promise<ImapFlow> {
	const client = new ImapFlow({
		host: options.host,
		port: options.port,
		secure: options.secure,
		auth: { user: options.user, pass: options.password },
		tls: { rejectUnauthorized: !options.insecure },
		logger: false,
	});
	await client.connect();
	return client;
}

/** Every mailbox that contains at least one note, with its note count. */
export async function listNoteFolders(client: ImapFlow): Promise<NoteFolder[]> {
	const folders: NoteFolder[] = [];
	for (const mailbox of await client.list()) {
		if (mailbox.flags.has("\\Noselect")) {
			continue;
		}
		const lock = await client.getMailboxLock(mailbox.path, { readOnly: true });
		try {
			const uids = await noteUids(client);
			if (uids.length > 0) {
				const name = mailbox.delimiter ? mailbox.path.split(mailbox.delimiter).join("/") : mailbox.path;
				folders.push({ path: mailbox.path, name, noteCount: uids.length });
			}
		} finally {
			lock.release();
		}
	}
	return folders.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * UIDs of the notes in the selected mailbox. Checks the header of every
 * message itself rather than using IMAP SEARCH HEADER: servers differ in
 * how (or whether) they search non-standard headers, and imapflow reports a
 * failed search as "no results".
 */
async function noteUids(client: ImapFlow): Promise<number[]> {
	const mailbox = client.mailbox;
	if (!mailbox || mailbox.exists === 0) {
		return [];
	}
	const uids: number[] = [];
	for await (const message of client.fetch("1:*", { uid: true, headers: [NOTE_HEADER] })) {
		const header = message.headers?.toString("utf8") ?? "";
		if (new RegExp(`^${NOTE_HEADER}:\\s*${NOTE_TYPE.replace(/\./g, "\\.")}`, "im").test(header)) {
			uids.push(message.uid);
		}
	}
	return uids;
}

export interface MailboxInfo {
	name: string;
	messages: number;
	/** Header names (not values) of the first message, for mailboxes that look like notes folders. */
	sampleHeaders?: string[];
	sampleContentType?: string;
}

/** What's on the server, for when no notes are found: every mailbox with
 * its message count, and the header names of a message from any mailbox
 * named like a notes folder. No subjects, senders or content. */
export async function describeMailboxes(client: ImapFlow): Promise<MailboxInfo[]> {
	const result: MailboxInfo[] = [];
	for (const mailbox of await client.list()) {
		if (mailbox.flags.has("\\Noselect")) {
			continue;
		}
		const name = mailbox.delimiter ? mailbox.path.split(mailbox.delimiter).join("/") : mailbox.path;
		const lock = await client.getMailboxLock(mailbox.path, { readOnly: true });
		try {
			const messages = client.mailbox ? client.mailbox.exists : 0;
			const info: MailboxInfo = { name, messages };
			if (messages > 0 && /note|notiz/i.test(name)) {
				const first = await client.fetchOne("1", { headers: true });
				const header = first && first.headers ? first.headers.toString("utf8") : "";
				info.sampleHeaders = [...header.matchAll(/^([A-Za-z0-9-]+):/gm)].map((m) => m[1]);
				info.sampleContentType = /^content-type:\s*([^;\r\n]+)/im.exec(header)?.[1];
			}
			result.push(info);
		} finally {
			lock.release();
		}
	}
	return result;
}

/** The notes of one folder, oldest first. Read-only: nothing is marked or moved. */
export async function* readNotes(client: ImapFlow, folder: NoteFolder): AsyncGenerator<AppleNote> {
	const lock = await client.getMailboxLock(folder.path, { readOnly: true });
	try {
		for (const uid of await noteUids(client)) {
			const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
			if (!message || !message.source) {
				continue;
			}
			// keepCidLinks: leave "cid:" references as they are (the importer maps
			// them to the attachments) instead of inlining images as data: URLs.
			const mail = await simpleParser(message.source, { keepCidLinks: true });
			const appleId = headerText(mail, "x-universally-unique-identifier");
			yield { folder, uid, id: appleId || mail.messageId || `${folder.path}#${uid}`, mail, raw: message.source };
		}
	} finally {
		lock.release();
	}
}

export function headerText(mail: ParsedMail, name: string): string {
	const value = mail.headers.get(name);
	if (value === undefined || value === null) {
		return "";
	}
	if (typeof value === "string") {
		return value.trim();
	}
	if (value instanceof Date) {
		return value.toISOString();
	}
	// Structured headers (Content-Type...) come as { value, params }.
	if (typeof value === "object" && "value" in value && typeof value.value === "string") {
		return value.value.trim();
	}
	return String(value).trim();
}
