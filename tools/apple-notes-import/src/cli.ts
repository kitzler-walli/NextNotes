import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { checkbox, password as promptPassword } from "@inquirer/prompts";
import { connect, listNoteFolders, type ImapOptions } from "./imapSource.js";
import { analyze } from "./analyze.js";
import { importNotes, notebookFor } from "./importNotes.js";
import { backupNotes } from "./backup.js";
import { NextNotesClient } from "./nextcloudApi.js";

const USAGE = `Apple Notes (IMAP) → NextNotes, one-time migration

  pnpm --filter @nextnotes/apple-notes-import start <command> [options]

Commands:
  analyze   Read-only survey: folders, note counts, formatting and attachment
            types (no note text is printed)
  import    Import the notes of the folders you pick into NextNotes
  backup    Save all notes to a local folder: each as its original .eml
            plus a readable .html (with its images/files), and an index.html

IMAP options:
  --host <host>        IMAP server (required)
  --user <user>        IMAP user name (required)
  --port <port>        default 993 (TLS) or 143 with --starttls
  --starttls           plain connection upgraded with STARTTLS (port 143)
  --insecure           accept a self-signed certificate

Import options:
  --nextcloud <url>    Nextcloud address, e.g. https://cloud.example.com
  --nc-user <user>     Nextcloud user
  --folder <name>      folder to import, e.g. "Notes/Haus" (repeatable);
                       without it you pick from a list
  --target <notebook>  notebook the folder "Notes" maps to (default /Notes);
                       subfolders become notebooks inside it
  --dry-run            show what would be imported, change nothing
  --state <file>       remembers imported notes so reruns skip them
                       (default ~/.nextnotes-apple-import.json)

Backup options:
  --out <dir>          where to write (default ./apple-notes-backup-<date>)
  --folder <name>      only these folders (repeatable; default: all)

Passwords are read from IMAP_PASSWORD / NEXTCLOUD_APP_PASSWORD or asked for.
For Nextcloud, use an app password (Personal settings → Security).`;

async function main(): Promise<void> {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		options: {
			host: { type: "string" },
			user: { type: "string" },
			port: { type: "string" },
			starttls: { type: "boolean", default: false },
			insecure: { type: "boolean", default: false },
			nextcloud: { type: "string" },
			"nc-user": { type: "string" },
			folder: { type: "string", multiple: true },
			target: { type: "string", default: "/Notes" },
			"dry-run": { type: "boolean", default: false },
			state: { type: "string", default: path.join(os.homedir(), ".nextnotes-apple-import.json") },
			out: { type: "string" },
			help: { type: "boolean", short: "h", default: false },
		},
	});
	const command = positionals[0];
	const needsNextcloud = command === "import" && !values["dry-run"];
	if (
		values.help ||
		!command ||
		!["analyze", "import", "backup"].includes(command) ||
		!values.host ||
		!values.user ||
		(needsNextcloud && (!values.nextcloud || !values["nc-user"]))
	) {
		console.log(USAGE);
		process.exitCode = values.help ? 0 : 1;
		return;
	}

	const imap: ImapOptions = {
		host: values.host,
		user: values.user,
		port: values.port ? Number(values.port) : values.starttls ? 143 : 993,
		secure: !values.starttls,
		insecure: values.insecure,
		password: process.env.IMAP_PASSWORD || (await promptPassword({ message: `IMAP password for ${values.user}@${values.host}:`, mask: true })),
	};
	const client = await connect(imap);
	try {
		if (command === "analyze") {
			await analyze(client);
			return;
		}
		const all = await listNoteFolders(client);
		if (command === "backup") {
			const wanted = values.folder && values.folder.length > 0 ? new Set(values.folder) : null;
			const folders = wanted ? all.filter((f) => wanted.has(f.name)) : all;
			if (folders.length === 0) {
				throw new Error(`No notes folder selected. Folders: ${all.map((f) => f.name).join(", ")}`);
			}
			const outDir = values.out ?? `apple-notes-backup-${new Date().toISOString().slice(0, 10)}`;
			await backupNotes(client, { folders, outDir });
			return;
		}
		const target = values.target;
		let folders = all;
		if (values.folder && values.folder.length > 0) {
			const wanted = new Set(values.folder);
			folders = all.filter((f) => wanted.has(f.name));
			const unknown = values.folder.filter((name) => !all.some((f) => f.name === name));
			if (unknown.length > 0) {
				throw new Error(`No notes folder named ${unknown.map((n) => `"${n}"`).join(", ")}. Folders: ${all.map((f) => f.name).join(", ")}`);
			}
		} else {
			folders = await checkbox({
				message: "Which folders should be imported? (space to select, enter to continue)",
				choices: all.map((f) => ({ name: `${f.name.padEnd(32)} ${String(f.noteCount).padStart(4)} notes → ${notebookFor(f.name, target)}`, value: f })),
				pageSize: 20,
			});
		}
		if (folders.length === 0) {
			console.log("No folders selected.");
			return;
		}
		let nextnotes: NextNotesClient | null = null;
		if (needsNextcloud) {
			nextnotes = new NextNotesClient({
				url: values.nextcloud!,
				user: values["nc-user"]!,
				password: process.env.NEXTCLOUD_APP_PASSWORD || (await promptPassword({ message: `Nextcloud app password for ${values["nc-user"]}:`, mask: true })),
			});
			await nextnotes.notebooks();
		}
		await importNotes(client, nextnotes, { folders, targetRoot: target, dryRun: values["dry-run"], statePath: values.state });
	} finally {
		await client.logout().catch(() => undefined);
	}
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
