# Changelog

All notable changes to NextNotes are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Administration settings → NextNotes: enter the sync server's address, create the shared secret, and see whether each part of the setup works.
- A notice instead of a failing app while the sync server isn't set up yet.
- Uninstalling the app removes its file type entry again.

### Fixed
- Images and attachments of a password-protected public link were served without the password. They now need the password, like the note itself.

### Changed
- The app no longer uses private Nextcloud classes.

## 0.1.13 - 2026-10-25

### Fixed
- A note created offline stays open while it reaches the server.

## 0.1.12 - 2026-10-24

### Changed
- On a weak connection the app switches to working offline instead of waiting on the network.

## 0.1.11 - 2026-09-30

### Fixed
- A request no longer fails while a note's file is briefly locked for renaming.

## 0.1.10 - 2026-09-30

### Fixed
- The note list follows changes made in the Files app and by sync clients.

## 0.1.9 - 2026-09-29

### Fixed
- Attachments open with the right viewer.

## 0.1.8 - 2026-09-29

### Fixed
- Notes created outside the editor open with the same content on every device.

## 0.1.7 - 2026-09-29

### Added
- PDF, image, video and audio attachments open in Nextcloud's viewer.

### Fixed
- An upload that is too large for the server says so.

## 0.1.6 - 2026-09-29

### Fixed
- The installable web app also works on servers without pretty URLs.

## 0.1.5 - 2026-09-29

First packaged version: rich editor, annotated images and drawings, file attachments, nested notebooks, sharing and public links, live sync, offline editing and the installable web app.
