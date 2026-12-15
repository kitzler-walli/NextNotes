<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Service\DocumentTextExtractor;
use OCA\NextNotes\Service\NextNotesConfig;
use OCA\NextNotes\Service\NoteFileService;
use OCA\NextNotes\Service\NoteIndexService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\BruteForceProtection;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\DataResponse;
use OCP\Constants;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\IRequest;

/**
 * Called only by the sync-server (Node/Hocuspocus), never a browser -
 * PublicPage because there's no Nextcloud user session for a backend
 * service to authenticate with; a shared-secret header is the real guard
 * here (see hasValidSecret()), matching the NEXTNOTES_SHARED_SECRET both
 * containers already share for collab-token verification.
 *
 * uid is passed explicitly by the caller (resolved from the connecting
 * client's own auth token - see NextcloudAuth in sync-server) rather than
 * derived from a session, since there isn't one.
 */
class InternalBundleController extends Controller {
	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private NoteFileService $fileService,
		private NoteIndexService $indexService,
		private DocumentTextExtractor $textExtractor,
		private NextNotesConfig $config,
	) {
		parent::__construct($appName, $request);
	}

	#[PublicPage]
	#[NoCSRFRequired]
	#[BruteForceProtection(action: 'nextnotes_internal')]
	public function show(int $fileId, string $uid): DataResponse {
		if (!$this->hasValidSecret()) {
			return $this->forbidden();
		}

		$file = $this->resolveFile($fileId, $uid);
		if ($file === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		$crdt = $this->fileService->readBundleFile($file, 'crdt.bin');

		return new DataResponse([
			'contentJson' => $this->fileService->readContent($file),
			'crdtBase64' => $crdt !== null ? base64_encode($crdt) : null,
		]);
	}

	/**
	 * uid here is whichever connected collaborator's context triggered this
	 * checkpoint (see NextcloudPersistence.onStoreDocument), and might only
	 * have read access at this exact moment (e.g. downgraded mid-session) -
	 * writing through their view would throw NotPermittedException. So the
	 * actual write always goes through the file's owner, who is
	 * guaranteed full permissions on their own file; the index row is
	 * attributed to the owner too, matching "my notes" list semantics
	 * (a note belongs to its owner's list regardless of who last edited it).
	 */
	#[PublicPage]
	#[NoCSRFRequired]
	#[BruteForceProtection(action: 'nextnotes_internal')]
	public function update(int $fileId, string $uid, array $contentJson, string $crdtBase64): DataResponse {
		if (!$this->hasValidSecret()) {
			return $this->forbidden();
		}

		$file = $this->resolveFile($fileId, $uid);
		if ($file === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		$owner = $file->getOwner();
		if ($owner === null) {
			return new DataResponse(['message' => 'no owner'], Http::STATUS_INTERNAL_SERVER_ERROR);
		}
		$ownerUid = $owner->getUID();

		$writableFile = $ownerUid === $uid ? $file : $this->resolveFile($fileId, $ownerUid);
		if ($writableFile === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		// A single zip round-trip for both entries, so a concurrent load
		// can never observe a newer content.json paired with a stale
		// crdt.bin (or vice versa) - see NoteFileService::writeCheckpoint().
		$this->fileService->writeCheckpoint($writableFile, $contentJson, (string)base64_decode($crdtBase64, true));

		[$title, $excerpt] = $this->textExtractor->extract($contentJson);

		// Cosmetic and non-essential to the checkpoint itself: never let a
		// rename hiccup (a collision edge case, odd title characters, ...)
		// lose the content that was just safely written above.
		try {
			$writableFile = $this->fileService->renameToMatchTitle($writableFile, $title);
		} catch (\Throwable) {
			// Best-effort - the content write above already succeeded.
		}

		$ownerFolder = $this->rootFolder->getUserFolder($ownerUid);
		$folderPath = $this->fileService->relativeFolderPath($writableFile, $ownerFolder);
		$this->indexService->upsert($writableFile->getId(), $ownerUid, $title, $excerpt, time(), $folderPath, true);

		return new DataResponse(['ok' => true]);
	}

	/**
	 * Lightweight companion to show()/update() - used by the sync-server's
	 * periodic mid-session re-check (see NextcloudAuth.connected() in
	 * sync-server) rather than fetching/decoding the whole bundle just to
	 * confirm access hasn't been revoked.
	 */
	#[PublicPage]
	#[NoCSRFRequired]
	#[BruteForceProtection(action: 'nextnotes_internal')]
	public function permission(int $fileId, string $uid): DataResponse {
		if (!$this->hasValidSecret()) {
			return $this->forbidden();
		}

		$file = $this->resolveFile($fileId, $uid);
		if ($file === null) {
			return new DataResponse(['permission' => null]);
		}

		$permission = ($file->getPermissions() & Constants::PERMISSION_UPDATE) ? 'write' : 'read';
		return new DataResponse(['permission' => $permission]);
	}

	private function resolveFile(int $fileId, string $uid): ?File {
		$userFolder = $this->rootFolder->getUserFolder($uid);
		$node = $userFolder->getById($fileId)[0] ?? null;
		return $node instanceof File ? $node : null;
	}

	/** A wrong secret counts as a failed attempt for the caller's address
	 * (Nextcloud then delays, and finally refuses, further tries). */
	private function forbidden(): DataResponse {
		$response = new DataResponse(['message' => 'forbidden'], Http::STATUS_FORBIDDEN);
		$response->throttle(['action' => 'nextnotes_internal']);
		return $response;
	}

	private function hasValidSecret(): bool {
		$expected = $this->config->sharedSecret();
		$provided = $this->request->getHeader('X-NextNotes-Secret');
		return $expected !== '' && hash_equals($expected, (string)$provided);
	}
}
