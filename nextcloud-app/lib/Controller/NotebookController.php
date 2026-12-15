<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Db\NoteMapper;
use OCA\NextNotes\Service\NotebookPaths;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\OCSController;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\Files\NotFoundException;
use OCP\IRequest;

/**
 * A notebook is a folder: "/Notes" (the default notebook) or any folder
 * below it - notebooks nest like folders ("/Notes/Work/Clients").
 * Notebooks are addressed by path; see NotebookPaths for what's accepted.
 */
class NotebookController extends OCSController {
	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private NoteMapper $noteMapper,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	/**
	 * Every notebook as a flat list, parents before children:
	 * [{name, path, parent}], parent null for "/Notes" itself.
	 */
	#[NoAdminRequired]
	public function index(): DataResponse {
		$notesRoot = $this->getOrCreateNotesRoot();
		$notebooks = [['name' => $notesRoot->getName(), 'path' => NotebookPaths::ROOT, 'parent' => null]];
		$this->collect($notesRoot, NotebookPaths::ROOT, 1, $notebooks);
		return new DataResponse($notebooks);
	}

	private function collect(Folder $folder, string $path, int $depth, array &$notebooks): void {
		if ($depth > NotebookPaths::MAX_DEPTH) {
			return;
		}
		foreach ($folder->getDirectoryListing() as $node) {
			if ($node instanceof Folder) {
				$childPath = $path . '/' . $node->getName();
				$notebooks[] = ['name' => $node->getName(), 'path' => $childPath, 'parent' => $path];
				$this->collect($node, $childPath, $depth + 1, $notebooks);
			}
		}
	}

	/** Creates a notebook named $name inside $parent (default: top level). */
	#[NoAdminRequired]
	public function create(string $name, string $parent = NotebookPaths::ROOT): DataResponse {
		$sanitized = NotebookPaths::sanitizeName($name);
		$parentPath = NotebookPaths::normalize($parent);
		if ($sanitized === '' || $parentPath === null) {
			return new DataResponse(['message' => 'invalid name or parent'], Http::STATUS_BAD_REQUEST);
		}
		$parentFolder = $this->getNotebookFolder($parentPath);
		if ($parentFolder === null) {
			return new DataResponse(['message' => 'parent notebook not found'], Http::STATUS_NOT_FOUND);
		}
		if ($parentFolder->nodeExists($sanitized)) {
			return new DataResponse(['message' => 'a notebook with this name already exists'], Http::STATUS_CONFLICT);
		}
		$folder = $parentFolder->newFolder($sanitized);
		return new DataResponse(['name' => $folder->getName(), 'path' => "$parentPath/{$folder->getName()}", 'parent' => $parentPath], Http::STATUS_CREATED);
	}

	/** Renames the notebook at $path (never "/Notes" itself). */
	#[NoAdminRequired]
	public function rename(string $path, string $newName): DataResponse {
		$notebookPath = NotebookPaths::normalize($path);
		$sanitized = NotebookPaths::sanitizeName($newName);
		if ($notebookPath === null || $notebookPath === NotebookPaths::ROOT || $sanitized === '') {
			return new DataResponse(['message' => 'invalid notebook or name'], Http::STATUS_BAD_REQUEST);
		}
		$folder = $this->getNotebookFolder($notebookPath);
		if ($folder === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		$parentPath = NotebookPaths::parent($notebookPath);
		if ($sanitized === $folder->getName()) {
			return new DataResponse(['name' => $sanitized, 'path' => $notebookPath, 'parent' => $parentPath]);
		}
		$parentFolder = $folder->getParent();
		if ($parentFolder->nodeExists($sanitized)) {
			return new DataResponse(['message' => 'a notebook with this name already exists'], Http::STATUS_CONFLICT);
		}
		$folder->move(rtrim($parentFolder->getPath(), '/') . '/' . $sanitized);
		$newPath = "$parentPath/$sanitized";
		// The physical rename is the source of truth; this keeps the derived
		// index (and so the lists) in step for every note in it and below.
		$this->noteMapper->renameFolderPrefix($this->userId, $notebookPath, $newPath);
		return new DataResponse(['name' => $sanitized, 'path' => $newPath, 'parent' => $parentPath]);
	}

	/** Moves the notebook at $path, with everything in it, into $parent. */
	#[NoAdminRequired]
	public function move(string $path, string $parent): DataResponse {
		$notebookPath = NotebookPaths::normalize($path);
		$parentPath = NotebookPaths::normalize($parent);
		if ($notebookPath === null || $parentPath === null || $notebookPath === NotebookPaths::ROOT) {
			return new DataResponse(['message' => 'invalid notebook or target'], Http::STATUS_BAD_REQUEST);
		}
		if (NotebookPaths::isWithin($parentPath, $notebookPath)) {
			return new DataResponse(['message' => 'a notebook cannot be moved into itself'], Http::STATUS_BAD_REQUEST);
		}
		if (NotebookPaths::parent($notebookPath) === $parentPath) {
			return new DataResponse(['name' => basename($notebookPath), 'path' => $notebookPath, 'parent' => $parentPath]);
		}
		$folder = $this->getNotebookFolder($notebookPath);
		$target = $this->getNotebookFolder($parentPath);
		if ($folder === null || $target === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		if ($target->nodeExists($folder->getName())) {
			return new DataResponse(['message' => 'a notebook with this name already exists there'], Http::STATUS_CONFLICT);
		}
		$folder->move(rtrim($target->getPath(), '/') . '/' . $folder->getName());
		$newPath = "$parentPath/{$folder->getName()}";
		$this->noteMapper->renameFolderPrefix($this->userId, $notebookPath, $newPath);
		return new DataResponse(['name' => $folder->getName(), 'path' => $newPath, 'parent' => $parentPath]);
	}

	/**
	 * Deletes via the normal Files API, so the notebook - with its notes
	 * and notebooks inside - moves to the trash as one recoverable item.
	 */
	#[NoAdminRequired]
	public function delete(string $path): DataResponse {
		$notebookPath = NotebookPaths::normalize($path);
		if ($notebookPath === null || $notebookPath === NotebookPaths::ROOT) {
			return new DataResponse(['message' => 'invalid notebook'], Http::STATUS_BAD_REQUEST);
		}
		$folder = $this->getNotebookFolder($notebookPath);
		if ($folder === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		$folder->delete();
		$this->noteMapper->deleteByFolderPrefix($this->userId, $notebookPath);
		return new DataResponse(['ok' => true]);
	}

	private function getNotebookFolder(string $notebookPath): ?Folder {
		$root = $this->getOrCreateNotesRoot();
		if ($notebookPath === NotebookPaths::ROOT) {
			return $root;
		}
		try {
			$node = $root->get(substr($notebookPath, strlen(NotebookPaths::ROOT) + 1));
		} catch (NotFoundException) {
			return null;
		}
		return $node instanceof Folder ? $node : null;
	}

	private function getOrCreateNotesRoot(): Folder {
		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		try {
			$node = $userFolder->get(NotebookPaths::ROOT);
		} catch (NotFoundException) {
			return $userFolder->newFolder(NotebookPaths::ROOT);
		}
		return $node instanceof Folder ? $node : $userFolder->newFolder(NotebookPaths::ROOT);
	}
}
