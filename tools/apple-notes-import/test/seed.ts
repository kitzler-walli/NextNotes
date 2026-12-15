/**
 * Loads the fixture notes into a test IMAP server (GreenMail in Docker, see
 * README.md): "Notes.Work--x.eml" goes to the folder Notes/Work. Also adds
 * an ordinary email to INBOX, which the tool must ignore.
 */
import fs from "node:fs";
import path from "node:path";
import { ImapFlow } from "imapflow";

const [host = "localhost", port = "3143", user = "test", pass = "test"] = process.argv.slice(2);
const client = new ImapFlow({ host, port: Number(port), secure: false, auth: { user, pass }, logger: false });
await client.connect();

const delimiter = (await client.list()).find((box) => box.delimiter)?.delimiter ?? ".";
const dir = path.join(import.meta.dirname, "fixtures");
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".eml")).sort()) {
	const folder = file.split("--")[0].split(".").join(delimiter);
	await client.mailboxCreate(folder).catch(() => undefined);
	await client.append(folder, fs.readFileSync(path.join(dir, file)));
	console.log(`${folder} <- ${file}`);
}
await client.append(
	"INBOX",
	"From: someone@localhost\r\nTo: test@localhost\r\nSubject: Not a note\r\nContent-Type: text/plain\r\n\r\nJust an email.\r\n",
);
console.log("INBOX <- ordinary email");
await client.logout();
