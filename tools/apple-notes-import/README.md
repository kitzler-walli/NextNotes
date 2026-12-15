# Apple Notes (IMAP) → NextNotes

One-time migration of Apple Notes stored in a mail account over IMAP (each
note is an email with `X-Uniform-Type-Identifier: com.apple.mail-note`,
usually in the folder `Notes` and its subfolders).

Run from the repository root after `pnpm install`:

```sh
pnpm --silent --filter @nextnotes/apple-notes-import start analyze \
  --host mail.example.lan --user me@example.lan [--insecure] [--starttls]
```

- `analyze` is read-only: folders with notes, counts, which formatting and
  attachment types occur. It prints no note text.

```sh
pnpm --silent --filter @nextnotes/apple-notes-import start import \
  --host mail.example.lan --user me@example.lan [--insecure] \
  --nextcloud https://cloud.example.com --nc-user me --dry-run
```

- `import` asks which folders to import (or takes `--folder "Notes/Haus"`,
  repeatable). "Notes" maps to the notebook `/Notes` (`--target` changes
  that), its subfolders to notebooks inside it, other folders (e.g.
  "Archive") to `/Notes/Archive`.
- `--dry-run` lists what would be imported and titles that occur in more
  than one selected folder (likely copies) - without changing anything.
- Imported notes are remembered in `~/.nextnotes-apple-import.json`
  (`--state`); a rerun skips them, and a note found in two selected folders
  (same Apple id) is imported once.
- Formatting kept: paragraphs and empty lines, headings, bold, italic,
  underline, strikethrough, lists, code blocks, tables. Fonts, sizes and
  colors are dropped, links keep their text. Images become inline images,
  other files attachments. The note's modification date and creation date
  are kept.
- For Nextcloud, use an app password (Personal settings → Security). The
  server needs NextNotes 0.1.7 or later (the import endpoint).
```sh
pnpm --silent --filter @nextnotes/apple-notes-import start backup \
  --host mail.example.lan --user me@example.lan [--insecure] [--out ~/Notes-Backup]
```

- `backup` saves every note (all folders, or `--folder …`) into a folder
  tree mirroring the IMAP folders: `<date> <title> <id>.eml` - the note's
  original message byte for byte, lossless - and `.html`, a readable copy
  whose images and files are in `…_files/`. `index.html` lists all notes.
  Read-only on the server; a second run into the same folder replaces the
  files instead of adding copies.

- `--insecure` accepts a self-signed certificate; `--starttls` connects on
  port 143 and upgrades, instead of TLS on 993.
- The IMAP password is asked for (or taken from `IMAP_PASSWORD`).

## Testing against a local IMAP server

```sh
docker run -d --name nn-imap -p 127.0.0.1:3143:3143 \
  -e GREENMAIL_OPTS='-Dgreenmail.setup.test.imap -Dgreenmail.users=test:test@localhost -Dgreenmail.hostname=0.0.0.0' \
  greenmail/standalone:2.1.3
npx tsx test/seed.ts localhost 3143 test test     # loads test/fixtures/*.eml
IMAP_PASSWORD=test npx tsx src/cli.ts analyze --host localhost --port 3143 --user test --starttls
```

The fixtures follow the format Apple Notes writes: an HTML body, images as
`multipart/related` parts referenced by `<img src="cid:…">`, other files as
parts referenced by `<object type="application/x-apple-msg-attachment" data="cid:…">`.
