# NextNotes

A note-taking app for [Nextcloud](https://nextcloud.com) with a rich editor,
images you can annotate, freehand drawings and file attachments. Each note is
one real file (`.nnote`) in your Nextcloud, so Nextcloud's own sharing and
file versions apply. Changes sync live between devices, and notes can be
edited offline.

NextNotes is an independent project. It is not affiliated with Nextcloud
GmbH; Nextcloud is a trademark of Nextcloud GmbH.

## Parts

| Folder | What it is |
|---|---|
| `nextcloud-app/` | The Nextcloud app (PHP): notes, notebooks, sharing, settings |
| `web/` | The user interface (TypeScript), built into `nextcloud-app/js/` |
| `sync-server/` | The sync server (Node.js, Hocuspocus) for live editing |
| `shared/` | Code shared by the web UI and the sync server |
| `apps/apple/` | The iPhone, iPad and Mac apps (Swift, around the web UI) |
| `tools/demo-data/` | The sample notes of the apps' demo mode; can also seed a server |
| `tools/apple-notes-import/` | One-time import of Apple Notes from an IMAP server |
| `e2e/` | End-to-end tests (Playwright) |

## Installing

NextNotes needs two things on your server: the Nextcloud app and the sync
server. See [docs/INSTALL.md](docs/INSTALL.md). Requirements: Nextcloud
33–35, HTTPS, and Docker or Node.js 22 for the sync server.

## Developing

```sh
pnpm install
pnpm dev:up                      # Nextcloud, sync server, database, proxy on http://localhost:8180
pnpm --filter nextnotes watch    # rebuild the web UI on change
pnpm test                        # unit tests (TypeScript and PHP)
cd e2e && npx playwright test    # end-to-end tests against the running stack
```

The development login is `admin` / `admin_dev_password`.

## Reporting problems

Bugs and wishes: [issues](https://github.com/kitzler-walli/NextNotes/issues).
Security problems: see [SECURITY.md](SECURITY.md).

## Licence

[AGPL-3.0-or-later](LICENSE). The licences of bundled libraries are listed
in the `*.LICENSE.txt` files next to the built scripts.
