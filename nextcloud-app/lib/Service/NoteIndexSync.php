<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

use OCA\NextNotes\Db\NoteMapper;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\Files\Node;
use Psr\Log\LoggerInterface;

/**
 * Keeps oc_nextnotes_notes in step with changes made outside NextNotes -
 * a .nnote file deleted, moved, copied or restored in the Files app, over
 * WebDAV or by a sync client (see Listener\NoteFileListener). NextNotes'
 * own writes update the index themselves.
 *
 * A note is indexed under its owner, with the path in the owner's files:
 * a recipient of a shared note acting on it must not move it into their
 * own list (the index is keyed by file id alone).
 */
class NoteIndexSync {
	public function __construct(
		private IRootFolder $rootFolder,
		private NoteFileService $fileService,
		private NoteMapper $noteMapper,
		private NoteIndexService $indexService,
		private DocumentTextExtractor $textExtractor,
		private LoggerInterface $logger,
	) {
	}

	public static function isNote(Node $node): bool {
		return $node instanceof File && str_ends_with($node->getName(), '.nnote');
	}

	/** Indexes a .nnote file (a no-op for anything else). */
	public function indexFile(File $file): void {
		if (!self::isNote($file)) {
			return;
		}
		try {
			$owner = $file->getOwner()?->getUID();
			if ($owner === null) {
				return;
			}
			$ownerFolder = $this->rootFolder->getUserFolder($owner);
			$node = $ownerFolder->getFirstNodeById($file->getId());
			if (!$node instanceof File) {
				// Not in the owner's files (e.g. in their trash).
				$this->noteMapper->deleteByFileId($file->getId());
				return;
			}
			[$title, $excerpt] = $this->textExtractor->extract($this->fileService->readContent($node));
			$this->indexService->upsert(
				$node->getId(),
				$owner,
				$title,
				$excerpt,
				$node->getMTime(),
				$this->fileService->relativeFolderPath($node, $ownerFolder),
				$this->fileService->bundleFileExists($node, 'crdt.bin'),
			);
		} catch (\Throwable $e) {
			// Never let the index break a file operation in Files or WebDAV.
			$this->logger->warning('Could not index note {path}: {message}', ['path' => $file->getPath(), 'message' => $e->getMessage(), 'exception' => $e]);
		}
	}

	/** Indexes a file if it's a note that isn't indexed yet (uploads, sync clients). */
	public function indexIfNew(File $file): void {
		if (!self::isNote($file)) {
			return;
		}
		if ($this->noteMapper->findByFileIds([$file->getId()]) === []) {
			$this->indexFile($file);
		}
	}

	/** Indexes every note in a folder (moved, copied or restored notebooks). */
	public function indexFolder(Folder $folder): void {
		foreach ($folder->getDirectoryListing() as $node) {
			if ($node instanceof Folder) {
				$this->indexFolder($node);
			} elseif ($node instanceof File) {
				$this->indexFile($node);
			}
		}
	}

	/**
	 * After a note was deleted from $absolutePath ("/uid/files/..."): drops
	 * its index row if that was the owner's copy. A recipient removing a
	 * shared note from their files only unshares it - the owner's note stays.
	 */
	public function removeDeleted(int $fileId, string $absolutePath): void {
		$row = $this->noteMapper->findByFileIds([$fileId])[0] ?? null;
		if ($row !== null && str_starts_with($absolutePath, '/' . $row->getUserId() . '/files/')) {
			$this->noteMapper->deleteByFileId($fileId);
		}
	}

	public function forget(int $fileId): void {
		$this->noteMapper->deleteByFileId($fileId);
	}

	/** After a folder was deleted: drops the rows of the notes that were in it ("/uid/files/Notes/X"). */
	public function removeFolder(string $absolutePath): void {
		if (preg_match('#^/([^/]+)/files(/.+)$#', $absolutePath, $match) !== 1) {
			return;
		}
		// Only the owner's rows are under this path; a recipient deleting a
		// shared folder from their files unshares it, and matches nothing.
		$this->noteMapper->deleteByFolderPrefix($match[1], rtrim($match[2], '/'));
	}
}
