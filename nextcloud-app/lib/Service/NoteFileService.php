<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Lock\ILockingProvider;
use OCP\Lock\LockedException;
use Psr\Log\LoggerInterface;
use RuntimeException;
use ZipArchive;

/**
 * Reads/writes the .nnote bundle (a zip container, same pattern as .odt/.docx)
 * through a real Nextcloud OCP\Files\File, so every write is a normal file
 * write and native Nextcloud versioning fires on it automatically.
 *
 * ZipArchive needs a local path, not a storage-backend-agnostic stream, so
 * each operation round-trips the file's bytes through a temp file. This
 * keeps it correct regardless of the underlying storage backend (local,
 * S3, etc.) at the cost of a full read/write per call — acceptable at
 * note-taking scale and note-sized bundles.
 *
 * content.json/meta.json use the readEntry/writeEntry primitives directly;
 * assets/*, ink/*, and (later) crdt.bin go through the public
 * readBundleFile/writeBundleFile/bundleFileExists wrappers below, since
 * their paths are dynamic (per-asset filenames) rather than fixed entries.
 */
class NoteFileService {
	private const CONTENT_ENTRY = 'content.json';
	/** How long a write waits for another write to the same bundle to
	 * finish (see writeEntries()) before giving up. */
	private const BUNDLE_LOCK_TIMEOUT_SECONDS = 10;
	private const META_ENTRY = 'meta.json';

	/** Nullable only so unit tests can build the service without one - see
	 * writeEntries() for what it's used for. */
	public function __construct(
		private ?ILockingProvider $lockingProvider = null,
		private ?LoggerInterface $logger = null,
	) {
	}

	public function createNote(Folder $folder, string $filename, string $title): File {
		$file = $folder->newFile($filename);
		$file->putContent($this->buildInitialBundle($title));
		return $file;
	}

	/**
	 * A notebook is just a folder (see the app's own architecture docs) -
	 * this is what lets the note index cache which notebook a note belongs
	 * to (oc_nextnotes_notes.folder) without a client ever needing to know
	 * about absolute filesystem paths. Returns e.g. "/Notes" or
	 * "/Notes/Personal", never with a trailing slash (except the root
	 * itself, which normalizes to "/").
	 */
	public function relativeFolderPath(File $file, Folder $userFolder): string {
		$parentPath = $file->getParent()->getPath();
		$rootPath = rtrim($userFolder->getPath(), '/');
		$relative = substr($parentPath, strlen($rootPath));
		return $relative === '' ? '/' : $relative;
	}

	public function readContent(File $file): array {
		return $this->readJsonEntry($file, self::CONTENT_ENTRY) ?? $this->emptyDocument();
	}

	public function writeContent(File $file, array $contentJson): void {
		$this->writeJsonEntry($file, self::CONTENT_ENTRY, $contentJson);
	}

	/**
	 * Writes content.json and crdt.bin in a single zip round-trip, so a
	 * concurrent load can never observe one updated and the other stale -
	 * unlike calling writeContent()/writeBundleFile() separately (two
	 * independent putContent()s), which leaves exactly that window open.
	 */
	public function writeCheckpoint(File $file, array $contentJson, string $crdtBinary): void {
		$this->writeEntries($file, [
			self::CONTENT_ENTRY => json_encode($contentJson, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT),
			'crdt.bin' => $crdtBinary,
		]);
	}

	/**
	 * Renames the physical file to match the note's derived title (see
	 * DocumentTextExtractor) so Files/share links/recent-files show a real
	 * name instead of the opaque random filename notes are created with.
	 * A no-op if the file's current name already matches.
	 *
	 * Cosmetic, so a lock doesn't fail the request: a freshly written note
	 * is often read right away by someone else (a desktop sync client
	 * downloading it, a server app scanning it) - seen failing imports on a
	 * real server. Retried briefly like writeEntries(); if the file stays
	 * locked it keeps its name, and the next save renames it.
	 */
	public function renameToMatchTitle(File $file, string $title): File {
		$desiredName = $this->sanitizeFilename($title) . '.nnote';
		if ($file->getName() === $desiredName) {
			return $file;
		}

		$parent = $file->getParent();
		$targetName = $desiredName;
		$suffix = 2;
		while ($parent->nodeExists($targetName)) {
			$targetName = $this->sanitizeFilename($title) . " ($suffix).nnote";
			$suffix++;
		}

		$target = rtrim($parent->getPath(), '/') . '/' . $targetName;
		for ($attempt = 1; ; $attempt++) {
			try {
				$file->move($target);
				return $file;
			} catch (LockedException $e) {
				if ($attempt >= 5) {
					$this->logger?->info('Note {name} is locked, not renamed to match its title this time', ['name' => $file->getName(), 'exception' => $e]);
					return $file;
				}
				usleep(100_000 * $attempt);
			}
		}
	}

	private function sanitizeFilename(string $title): string {
		$clean = preg_replace('/[\\/:*?"<>|\x00-\x1F]/', ' ', $title) ?? $title;
		$clean = trim(preg_replace('/\s+/', ' ', $clean) ?? $clean);
		$clean = mb_substr($clean, 0, 100);
		return $clean !== '' ? $clean : 'Untitled note';
	}

	public function readMeta(File $file): array {
		return $this->readJsonEntry($file, self::META_ENTRY) ?? [];
	}

	public function writeMeta(File $file, array $meta): void {
		$this->writeJsonEntry($file, self::META_ENTRY, $meta);
	}

	/** @param string $relativePath e.g. "assets/<uuid>.jpg" or "ink/<uuid>.json" */
	public function readBundleFile(File $file, string $relativePath): ?string {
		return $this->readEntry($file, $relativePath);
	}

	public function writeBundleFile(File $file, string $relativePath, string $data): void {
		$this->writeEntry($file, $relativePath, $data);
	}

	/**
	 * Stores an uploaded asset in the bundle and returns its id. A file
	 * attachment's id embeds its own sanitized original filename (the
	 * download's Content-Disposition name, see AssetController::show());
	 * images and drawings get a random hex id plus extension.
	 */
	public function storeAsset(File $file, string $kind, string $data, string $originalName, string $mimeType): string {
		$assetId = $kind === 'attachment'
			? bin2hex(random_bytes(4)) . '-' . self::sanitizeAttachmentFilename($originalName)
			: bin2hex(random_bytes(8)) . self::guessExtension($originalName, $mimeType);
		$this->writeBundleFile($file, "$kind/$assetId", $data);
		return $assetId;
	}

	public static function sanitizeAttachmentFilename(string $originalName): string {
		$base = basename($originalName);
		$clean = preg_replace('/[\\/:*?"<>|\x00-\x1F]/', '_', $base) ?? $base;
		$clean = trim($clean);
		$clean = mb_substr($clean, 0, 150);
		return $clean !== '' ? $clean : 'file';
	}

	/** Root-relative URL of a bundle asset - the form notes store in image/attachment srcs. */
	public static function assetUrl(string $webroot, int $fileId, string $kind, string $assetId): string {
		return $webroot . "/ocs/v2.php/apps/nextnotes/api/v1/notes/$fileId/assets/$kind/" . rawurlencode($assetId);
	}

	/**
	 * Content-Disposition for serving a bundle asset as a download. An
	 * attachment is stored as "<8 hex>-<name>" (storeAsset()); the download
	 * gets the name the user knows. filename= is an ASCII fallback,
	 * filename*= carries the exact UTF-8 name.
	 */
	public static function downloadContentDisposition(string $kind, string $assetId): string {
		$name = $kind === 'attachment' ? (preg_replace('/^[0-9a-f]{8}-(?=.)/', '', $assetId) ?? $assetId) : $assetId;
		$ascii = preg_replace('/[^\x20-\x7E]|["\\\\]/', '_', $name) ?? 'file';
		return 'attachment; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode($name);
	}

	public static function guessExtension(string $originalName, string $mimeType): string {
		$fromName = strtolower(pathinfo($originalName, PATHINFO_EXTENSION));
		if ($fromName !== '') {
			return ".$fromName";
		}
		return match ($mimeType) {
			'image/png' => '.png',
			'image/jpeg' => '.jpg',
			'image/webp' => '.webp',
			'image/gif' => '.gif',
			'image/heic' => '.heic',
			'image/svg+xml' => '.svg',
			'application/json' => '.json',
			'application/pdf' => '.pdf',
			default => '.bin',
		};
	}

	public function bundleFileExists(File $file, string $relativePath): bool {
		return $this->readEntry($file, $relativePath) !== null;
	}

	private function readJsonEntry(File $file, string $entryName): ?array {
		$raw = $this->readEntry($file, $entryName);
		if ($raw === null) {
			return null;
		}
		return json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
	}

	private function writeJsonEntry(File $file, string $entryName, array $data): void {
		$this->writeEntry($file, $entryName, json_encode($data, JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT));
	}

	private function readEntry(File $file, string $entryName): ?string {
		$tmpPath = $this->downloadToTemp($file);
		try {
			$zip = new ZipArchive();
			if ($zip->open($tmpPath) !== true) {
				throw new RuntimeException('Unable to open .nnote bundle for fileid ' . $file->getId());
			}
			$data = $zip->getFromName($entryName);
			$zip->close();
			return $data === false ? null : $data;
		} finally {
			unlink($tmpPath);
		}
	}

	private function writeEntry(File $file, string $entryName, string $data): void {
		$this->writeEntries($file, [$entryName => $data]);
	}

	/**
	 * @param array<string, string> $entries entryName => raw data
	 *
	 * Retries on LockedException: a note's .nnote file is written from two
	 * independent places that can legitimately land within the same
	 * instant - the collaborative editor's own debounced checkpoint (via
	 * the sync-server's internal bundle endpoint) and a direct asset
	 * upload like this one (e.g. an ink stroke, saved as soon as the user
	 * finishes drawing). Nextcloud's own file locking treats that as a
	 * normal, transient, retry-safe condition, not a real conflict - since
	 * these two writers touch disjoint parts of the same zip (checkpoint
	 * writes content.json/crdt.bin, this writes assets/ or ink/), losing
	 * the write outright here would silently drop the user's data instead.
	 */
	private function writeEntries(File $file, array $entries): void {
		// Every write is a read-modify-write of the whole zip (read it, add
		// entries, write it back), and Nextcloud's own file lock only covers
		// the final putContent(), not the read before it. Two overlapping
		// writes (e.g. an image upload and a shapes.json save, or two
		// uploads) could therefore each read the same old zip and the later
		// one silently overwrite the other's new entry - and, confirmed via
		// hands-on testing, overlapping writes also collided on that file
		// lock often enough to exhaust the retries below and fail the
		// upload with a 500. A per-bundle app-level lock around the whole
		// read-modify-write serializes this app's own writers; the retry
		// loop is left for the brief file locks other code (previews,
		// downloads, sync clients) can still hold.
		$lockKey = 'nextnotes/bundle/' . $file->getId();
		$this->acquireBundleLock($lockKey);
		try {
			$attempt = 0;
			while (true) {
				try {
					$this->writeEntriesOnce($file, $entries);
					return;
				} catch (LockedException $e) {
					$attempt++;
					if ($attempt >= 5) {
						throw $e;
					}
					usleep(100_000 * $attempt);
				}
			}
		} finally {
			$this->lockingProvider?->releaseLock($lockKey, ILockingProvider::LOCK_EXCLUSIVE);
		}
	}

	/**
	 * Deletes the note's file (to the trash bin). A write that is still in
	 * flight - an upload, the editor's checkpoint, a preview being made -
	 * holds a lock on the file for a moment: wait for this app's own
	 * writers, and retry the short locks of others, instead of failing the
	 * delete.
	 *
	 * @throws LockedException when the file stays locked
	 */
	public function deleteNote(File $file): void {
		$lockKey = 'nextnotes/bundle/' . $file->getId();
		$this->acquireBundleLock($lockKey);
		try {
			$attempt = 0;
			while (true) {
				try {
					$file->delete();
					return;
				} catch (LockedException $e) {
					$attempt++;
					if ($attempt >= 8) {
						throw $e;
					}
					usleep(100_000 * $attempt);
				}
			}
		} finally {
			$this->lockingProvider?->releaseLock($lockKey, ILockingProvider::LOCK_EXCLUSIVE);
		}
	}

	/** Waits (polling) for the exclusive app-level lock on one bundle - see
	 * writeEntries(). */
	private function acquireBundleLock(string $lockKey): void {
		if ($this->lockingProvider === null) {
			return;
		}
		$deadline = microtime(true) + self::BUNDLE_LOCK_TIMEOUT_SECONDS;
		while (true) {
			try {
				$this->lockingProvider->acquireLock($lockKey, ILockingProvider::LOCK_EXCLUSIVE, 'NextNotes bundle write');
				return;
			} catch (LockedException $e) {
				if (microtime(true) >= $deadline) {
					throw $e;
				}
				usleep(50_000);
			}
		}
	}

	/** @param array<string, string> $entries entryName => raw data */
	private function writeEntriesOnce(File $file, array $entries): void {
		$tmpPath = $this->downloadToTemp($file);
		try {
			$zip = new ZipArchive();
			if ($zip->open($tmpPath) !== true) {
				throw new RuntimeException('Unable to open .nnote bundle for fileid ' . $file->getId());
			}
			foreach ($entries as $entryName => $data) {
				$zip->addFromString($entryName, $data);
			}
			$zip->close();
			$file->putContent(file_get_contents($tmpPath));
		} finally {
			unlink($tmpPath);
		}
	}

	private function downloadToTemp(File $file): string {
		$tmpPath = tempnam(sys_get_temp_dir(), 'nnote');
		if ($tmpPath === false) {
			throw new RuntimeException('Unable to allocate temp file for .nnote bundle');
		}
		file_put_contents($tmpPath, $file->getContent());
		return $tmpPath;
	}

	private function buildInitialBundle(string $title): string {
		$tmpPath = tempnam(sys_get_temp_dir(), 'nnote');
		if ($tmpPath === false) {
			throw new RuntimeException('Unable to allocate temp file for .nnote bundle');
		}

		$zip = new ZipArchive();
		$zip->open($tmpPath, ZipArchive::CREATE | ZipArchive::OVERWRITE);
		$zip->addFromString(self::CONTENT_ENTRY, json_encode($this->emptyDocument(), JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT));
		$zip->addFromString(self::META_ENTRY, json_encode([
			'title' => $title,
			'pinned' => false,
			'color' => null,
			'createdAt' => time(),
		], JSON_THROW_ON_ERROR | JSON_PRETTY_PRINT));
		$zip->close();

		$bytes = file_get_contents($tmpPath);
		unlink($tmpPath);
		return $bytes;
	}

	private function emptyDocument(): array {
		return [
			'type' => 'doc',
			'content' => [
				['type' => 'paragraph'],
			],
		];
	}
}
