<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Db\NoteMapper;
use OCA\NextNotes\Service\DocumentTextExtractor;
use OCA\NextNotes\Service\ImportDocumentBuilder;
use OCA\NextNotes\Service\NotebookPaths;
use OCA\NextNotes\Service\NoteFileService;
use OCA\NextNotes\Service\NoteIndexService;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\OCSController;
use OCP\Constants;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\Files\NotFoundException;
use OCP\Files\NotPermittedException;
use OCP\IRequest;
use OCP\Lock\LockedException;
use OCP\IURLGenerator;
use OCP\IUserManager;
use OCP\Share\IManager;
use OCP\Share\IShare;

/**
 * An OCSController (not a plain Controller) so the same API works from both
 * the browser session (Phase 3's web frontend) and Basic-Auth clients (the
 * native apps, later) without per-request CSRF tokens: Nextcloud's security
 * middleware exempts OCSController requests that send OCS-APIRequest: true
 * (or use Bearer auth) from the strict CSRF check it would otherwise apply
 * to a plain Controller regardless of auth method.
 */
class NoteApiController extends OCSController {
	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private NoteFileService $fileService,
		private NoteMapper $noteMapper,
		private NoteIndexService $indexService,
		private DocumentTextExtractor $textExtractor,
		private IManager $shareManager,
		private IUserManager $userManager,
		private IURLGenerator $urlGenerator,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	public function index(): DataResponse {
		return new DataResponse($this->noteMapper->findAllForUser($this->userId));
	}

	/**
	 * Notes owned by someone else but shared with the current user (via a
	 * direct user share or a group they belong to) - a separate list from
	 * index(), since oc_nextnotes_notes indexes every note under its
	 * owner's uid only (see InternalBundleController's docblock on why),
	 * so a plain findAllForUser() can never surface these.
	 */
	#[NoAdminRequired]
	public function sharedWithMe(): DataResponse {
		$shares = array_merge(
			$this->shareManager->getSharedWith($this->userId, IShare::TYPE_USER, null, -1),
			$this->shareManager->getSharedWith($this->userId, IShare::TYPE_GROUP, null, -1),
		);

		/** @var array<int, IShare> $bestShareByFileId */
		$bestShareByFileId = [];
		foreach ($shares as $share) {
			if ($share->getNode()->getMimetype() !== 'application/x-nextnotes') {
				continue;
			}
			$fileId = $share->getNode()->getId();
			// The same note can be reachable via more than one overlapping
			// share (e.g. direct + group) - keep whichever grants the most.
			if (!isset($bestShareByFileId[$fileId]) || $share->getPermissions() > $bestShareByFileId[$fileId]->getPermissions()) {
				$bestShareByFileId[$fileId] = $share;
			}
		}

		if ($bestShareByFileId === []) {
			return new DataResponse([]);
		}

		$notesByFileId = [];
		foreach ($this->noteMapper->findByFileIds(array_keys($bestShareByFileId)) as $note) {
			$notesByFileId[$note->getFileid()] = $note;
		}

		$result = [];
		foreach ($bestShareByFileId as $fileId => $share) {
			$note = $notesByFileId[$fileId] ?? null;
			if ($note === null) {
				// Every .nnote is indexed on creation (see create()) - this
				// would only happen if the index row was somehow lost;
				// occ nextnotes:reindex (run by the owner) would restore it.
				continue;
			}

			$ownerUid = $share->getShareOwner();
			$result[] = [
				'fileId' => $fileId,
				'title' => $note->getTitle(),
				'excerpt' => $note->getExcerpt(),
				'updatedAt' => $note->getUpdatedAt(),
				'ownerUid' => $ownerUid,
				'ownerDisplayName' => $this->userManager->get($ownerUid)?->getDisplayName() ?? $ownerUid,
				'permission' => ($share->getPermissions() & Constants::PERMISSION_UPDATE) ? 'write' : 'read',
			];
		}

		return new DataResponse($result);
	}

	/**
	 * `contentJson` + `crdtBase64` (both or neither) create the note with
	 * an existing document - a note written offline on a device. The
	 * device's own Yjs history becomes the note's crdt.bin, so when that
	 * device then connects to the sync-server both sides share one history
	 * and nothing is duplicated (a note seeded server-side from
	 * content.json would be a second, unrelated history).
	 */
	#[NoAdminRequired]
	public function create(string $path = '/Notes', string $title = 'Untitled note', ?string $contentJson = null, ?string $crdtBase64 = null): DataResponse {
		$path = NotebookPaths::normalize($path) ?? '';
		if ($path === '') {
			return new DataResponse(['message' => 'invalid notebook'], Http::STATUS_BAD_REQUEST);
		}
		$userFolder = $this->rootFolder->getUserFolder($this->userId);

		$initial = null;
		if ($contentJson !== null || $crdtBase64 !== null) {
			$initial = self::parseInitialDocument($contentJson, $crdtBase64);
			if ($initial === null) {
				return new DataResponse(['message' => 'contentJson and crdtBase64 must both be valid'], Http::STATUS_BAD_REQUEST);
			}
		}

		try {
			$folder = $userFolder->get($path);
		} catch (NotFoundException) {
			$folder = $userFolder->newFolder($path);
		}
		if (!$folder instanceof Folder) {
			return new DataResponse(['message' => 'path is not a folder'], Http::STATUS_BAD_REQUEST);
		}

		$file = $this->fileService->createNote($folder, $this->generateFilename(), $title);
		if ($initial !== null) {
			$this->fileService->writeCheckpoint($file, $initial[0], $initial[1]);
		}

		[$extractedTitle, $excerpt] = $this->textExtractor->extract($this->fileService->readContent($file));
		$file = $this->fileService->renameToMatchTitle($file, $extractedTitle);
		$folderPath = $this->fileService->relativeFolderPath($file, $userFolder);
		$note = $this->indexService->upsert($file->getId(), $this->userId, $extractedTitle, $excerpt, time(), $folderPath, $initial !== null);

		return new DataResponse($note, Http::STATUS_CREATED);
	}

	/** Image types browsers render inline - anything else becomes an attachment. */
	private const INLINE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp'];
	private const MAX_IMPORT_FILES = 20;

	/**
	 * Creates a note from shared content in one request - what the native
	 * apps' share extensions send (they can't run the editor): optional
	 * `text` and `url`, plus uploaded files `file0`, `file1`, … Images
	 * become image nodes, anything else file attachments. The note is
	 * brand new and never opened, so writing content.json directly is safe:
	 * the sync-server seeds its Yjs history from it on first open.
	 */
	#[NoAdminRequired]
	public function import(string $path = '/Notes', string $text = '', string $url = ''): DataResponse {
		$path = NotebookPaths::normalize($path) ?? '';
		if ($path === '') {
			return new DataResponse(['message' => 'invalid notebook'], Http::STATUS_BAD_REQUEST);
		}
		$uploads = [];
		for ($i = 0; $i < self::MAX_IMPORT_FILES; $i++) {
			$upload = $this->request->getUploadedFile("file$i");
			if (!is_array($upload) || !isset($upload['tmp_name']) || !is_uploaded_file($upload['tmp_name'])) {
				break;
			}
			$uploads[] = $upload;
		}
		if (trim($text) === '' && trim($url) === '' && $uploads === []) {
			return new DataResponse(['message' => 'nothing to import'], Http::STATUS_BAD_REQUEST);
		}

		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		try {
			$folder = $userFolder->get($path);
		} catch (NotFoundException) {
			$folder = $userFolder->newFolder($path);
		}
		if (!$folder instanceof Folder) {
			return new DataResponse(['message' => 'path is not a folder'], Http::STATUS_BAD_REQUEST);
		}
		$file = $this->fileService->createNote($folder, $this->generateFilename(), 'Shared note');

		$items = [];
		foreach ($uploads as $upload) {
			$data = file_get_contents($upload['tmp_name']);
			if ($data === false) {
				continue;
			}
			$name = (string)($upload['name'] ?? '');
			$type = (string)($upload['type'] ?? '');
			$size = $type !== '' && in_array($type, self::INLINE_IMAGE_TYPES, true) ? @getimagesizefromstring($data) : false;
			if ($size !== false) {
				$assetId = $this->fileService->storeAsset($file, 'asset', $data, $name, $type);
				$items[] = ['type' => 'image', 'src' => $this->assetUrl($file->getId(), 'asset', $assetId), 'width' => (int)$size[0], 'height' => (int)$size[1]];
			} else {
				$assetId = $this->fileService->storeAsset($file, 'attachment', $data, $name, $type);
				$items[] = ['type' => 'attachment', 'src' => $this->assetUrl($file->getId(), 'attachment', $assetId), 'filename' => NoteFileService::sanitizeAttachmentFilename($name), 'size' => strlen($data)];
			}
		}

		$document = ImportDocumentBuilder::build($text, $url, $items);
		$this->fileService->writeContent($file, $document);
		[$extractedTitle, $excerpt] = $this->textExtractor->extract($document);
		$file = $this->fileService->renameToMatchTitle($file, $extractedTitle);
		$folderPath = $this->fileService->relativeFolderPath($file, $userFolder);
		$note = $this->indexService->upsert($file->getId(), $this->userId, $extractedTitle, $excerpt, time(), $folderPath);

		return new DataResponse($note, Http::STATUS_CREATED);
	}

	/**
	 * Sets the content of a note created for an import
	 * (tools/apple-notes-import): the importer creates an empty note, uploads
	 * its images and files through the assets endpoint (which returns their
	 * URLs), then sends the document together with its Yjs state - built from
	 * the same schema, like an offline-created note (create()) - and the
	 * original dates (Unix seconds; 0 = now).
	 *
	 * The Yjs state is required: a note with content but no crdt.bin gets it
	 * seeded by the sync server on first open, and two overlapping seeds
	 * (e.g. the offline precache and the editor opening it) merge into
	 * duplicated content. Only for a note never opened in the editor.
	 */
	#[NoAdminRequired]
	public function importContent(int $fileId, string $contentJson, string $crdtBase64, int $modifiedAt = 0, int $createdAt = 0): DataResponse {
		$file = $this->getOwnedFile($fileId);
		if ($file === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		if (!($file->getPermissions() & Constants::PERMISSION_UPDATE)) {
			return new DataResponse(['message' => 'forbidden'], Http::STATUS_FORBIDDEN);
		}
		if ($this->fileService->bundleFileExists($file, 'crdt.bin')) {
			return new DataResponse(['message' => 'note has already been edited'], Http::STATUS_CONFLICT);
		}
		$initial = self::parseInitialDocument($contentJson, $crdtBase64);
		if ($initial === null) {
			return new DataResponse(['message' => 'contentJson and crdtBase64 must both be valid'], Http::STATUS_BAD_REQUEST);
		}
		[$document, $crdt] = $initial;

		$this->fileService->writeCheckpoint($file, $document, $crdt);
		[$extractedTitle, $excerpt] = $this->textExtractor->extract($document);
		$meta = $this->fileService->readMeta($file);
		$meta['title'] = $extractedTitle;
		if ($createdAt > 0) {
			$meta['createdAt'] = $createdAt;
		}
		$this->fileService->writeMeta($file, $meta);
		$file = $this->fileService->renameToMatchTitle($file, $extractedTitle);
		$modifiedAt = $modifiedAt > 0 ? $modifiedAt : time();
		$file->touch($modifiedAt);
		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		$note = $this->indexService->upsert($file->getId(), $this->userId, $extractedTitle, $excerpt, $modifiedAt, $this->fileService->relativeFolderPath($file, $userFolder), true);
		return new DataResponse($note);
	}

	/** Same root-relative form the web client stores (assetsApi.assetUrl()). */
	private function assetUrl(int $fileId, string $kind, string $assetId): string {
		return NoteFileService::assetUrl($this->urlGenerator->getWebroot(), $fileId, $kind, $assetId);
	}

	/** @return array{0: array, 1: string}|null [contentJson, crdt binary] */
	public static function parseInitialDocument(?string $contentJson, ?string $crdtBase64): ?array {
		if ($contentJson === null || $crdtBase64 === null) {
			return null;
		}
		try {
			$doc = json_decode($contentJson, true, 512, JSON_THROW_ON_ERROR);
		} catch (\JsonException) {
			return null;
		}
		if (!is_array($doc) || ($doc['type'] ?? null) !== 'doc') {
			return null;
		}
		$crdt = base64_decode($crdtBase64, true);
		if ($crdt === false || $crdt === '') {
			return null;
		}
		return [$doc, $crdt];
	}

	/**
	 * The note's Yjs history (crdt.bin), so a device can keep an offline
	 * copy that shares the server's history and merges cleanly - never a
	 * copy rebuilt from content.json. `null` for a note that has never been
	 * opened in the editor (the sync-server seeds and stores it then).
	 * Works for notes shared with the user too, like the collab token.
	 */
	#[NoAdminRequired]
	public function state(int $fileId): DataResponse {
		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		$node = $userFolder->getById($fileId)[0] ?? null;
		if (!$node instanceof File) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		$crdt = $this->fileService->readBundleFile($node, 'crdt.bin');
		return new DataResponse([
			'fileId' => $fileId,
			'crdtBase64' => $crdt === null ? null : base64_encode($crdt),
			'updatedAt' => $node->getMTime(),
		]);
	}

	/**
	 * Read-only, so safe to keep even though nothing calls it yet - a
	 * future native client that hasn't opened a collab session for a note
	 * can use this to show something before connecting. There is
	 * deliberately no equivalent write endpoint here: every live edit goes
	 * through Yjs/InternalBundleController, and a separate REST write path
	 * that only ever touched content.json (never crdt.bin) would silently
	 * lose data the moment it raced a real checkpoint.
	 */
	#[NoAdminRequired]
	public function show(int $fileId): DataResponse {
		$file = $this->getOwnedFile($fileId);
		if ($file === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		return new DataResponse([
			'fileId' => $file->getId(),
			'content' => $this->fileService->readContent($file),
			'meta' => $this->fileService->readMeta($file),
		]);
	}

	/**
	 * Deletes via the normal Nextcloud Files API, so this is a move to the
	 * user's trash bin (recoverable there) like any other file delete, not
	 * a hard delete.
	 */
	#[NoAdminRequired]
	public function delete(int $fileId): DataResponse {
		// A write that is still in flight (an upload, the editor's
		// checkpoint) can hold a lock on the file, or replace it so that
		// the node looked up a moment ago no longer matches. Both pass:
		// look the file up afresh and try again, instead of answering
		// with an error for a note that is simply busy.
		$found = false;
		for ($attempt = 1; $attempt <= 6; $attempt++) {
			$file = $this->getOwnedFile($fileId);
			if ($file === null) {
				if ($found || $attempt >= 3) {
					break;
				}
				usleep(150_000);
				continue;
			}
			$found = true;
			// Someone a note is shared with may delete it only if the
			// share allows that - and the index row is the owner's: it
			// goes when the owner deletes, or when the file really is
			// gone (NoteFileListener hears that), never just because a
			// recipient asked.
			$isOwner = $file->getOwner()?->getUID() === $this->userId;
			try {
				$this->fileService->deleteNote($file);
				if ($isOwner) {
					$this->noteMapper->deleteByFileId($fileId);
				}
				return new DataResponse(['ok' => true]);
			} catch (NotPermittedException) {
				return new DataResponse(['message' => 'forbidden'], Http::STATUS_FORBIDDEN);
			} catch (LockedException|NotFoundException) {
				usleep(150_000 * $attempt);
			}
		}

		if (!$found) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		if ($this->getOwnedFile($fileId) === null) {
			// Gone after all (the last try did delete it); the index
			// follows through NoteFileListener.
			return new DataResponse(['ok' => true]);
		}
		// Still busy: the client may try again.
		return new DataResponse(['message' => 'busy'], Http::STATUS_LOCKED);
	}

	/**
	 * Moves a note to a different notebook (folder) - $folder must be
	 * "/Notes" or a direct child of it, matching how every other notebook
	 * boundary in this app is enforced (see NotebookController), even
	 * though Nextcloud's own filesystem would happily move a file
	 * anywhere in the user's account.
	 */
	#[NoAdminRequired]
	public function move(int $fileId, string $folder): DataResponse {
		$folder = NotebookPaths::normalize($folder) ?? '';
		if ($folder === '') {
			return new DataResponse(['message' => 'invalid folder'], Http::STATUS_BAD_REQUEST);
		}

		$file = $this->getOwnedFile($fileId);
		if ($file === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		try {
			$targetFolder = $userFolder->get($folder);
		} catch (NotFoundException) {
			return new DataResponse(['message' => 'notebook not found'], Http::STATUS_NOT_FOUND);
		}
		if (!$targetFolder instanceof Folder) {
			return new DataResponse(['message' => 'notebook not found'], Http::STATUS_NOT_FOUND);
		}

		$currentFolder = $this->fileService->relativeFolderPath($file, $userFolder);
		if ($currentFolder === $folder) {
			return new DataResponse(['fileId' => $fileId, 'folder' => $folder]);
		}
		if ($targetFolder->nodeExists($file->getName())) {
			return new DataResponse(['message' => 'a note with this filename already exists in the target notebook'], Http::STATUS_CONFLICT);
		}

		$file->move(rtrim($targetFolder->getPath(), '/') . '/' . $file->getName());

		// The physical move above is the source of truth; this just keeps
		// the derived index (and therefore the sidebar) from showing the
		// note under its old notebook until its next checkpoint.
		$note = $this->noteMapper->findByFileId($fileId);
		$note->setFolder($folder);
		$this->noteMapper->update($note);

		return new DataResponse(['fileId' => $fileId, 'folder' => $folder]);
	}

	/**
	 * Pins/unpins a note to the top of its lists. Purely index state (like
	 * the title/excerpt), not note content - so it isn't synced into the
	 * .nnote bundle and doesn't bump the note's own modification time.
	 */
	#[NoAdminRequired]
	public function pin(int $fileId, bool $pinned): DataResponse {
		if ($this->getOwnedFile($fileId) === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		$note = $this->noteMapper->findByFileId($fileId);
		// getOwnedFile() also resolves notes shared *into* this user's
		// folder, but the index row (and so its pin) belongs to the owner -
		// a recipient pinning a shared note must not reorder the owner's list.
		if ($note->getUserId() !== $this->userId) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		$note->setPinned($pinned);
		$this->noteMapper->update($note);
		return new DataResponse(['fileId' => $fileId, 'pinned' => $pinned]);
	}

	private function getOwnedFile(int $fileId): ?File {
		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		$node = $userFolder->getById($fileId)[0] ?? null;
		return $node instanceof File ? $node : null;
	}

	private function generateFilename(): string {
		return bin2hex(random_bytes(8)) . '.nnote';
	}
}
