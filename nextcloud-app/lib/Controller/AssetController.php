<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Service\NoteFileService;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\DataDisplayResponse;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\Http\Response;
use OCP\AppFramework\OCSController;
use OCP\Constants;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\IRequest;
use OCP\IURLGenerator;
use OCP\Util;

/**
 * Stores images (kind=asset), annotation shape data (kind=shapes), and
 * arbitrary file attachments (kind=attachment) inside the .nnote bundle,
 * under assets/, shapes/, or attachments/ respectively - the
 * annotatedImage node's src/shapesRef attrs and the fileAttachment node's
 * src attr reference these by assetId, never embedding the bytes/points
 * directly in content.json.
 */
class AssetController extends OCSController {
	private const ALLOWED_KINDS = ['asset', 'shapes', 'attachment'];

	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private NoteFileService $fileService,
		private IURLGenerator $urlGenerator,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	public function create(int $fileId, string $kind = 'asset'): DataResponse {
		if (!in_array($kind, self::ALLOWED_KINDS, true)) {
			return new DataResponse(['message' => 'invalid kind'], Http::STATUS_BAD_REQUEST);
		}

		$file = $this->getOwnedFile($fileId);
		if ($file === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}
		// Nextcloud's storage layer would throw on putContent() for a
		// read-only share anyway, but this is the one write path in the
		// app that didn't reason about permissions explicitly - checking
		// up front gives a clean 403 instead of relying on that implicitly.
		if (!($file->getPermissions() & Constants::PERMISSION_UPDATE)) {
			return new DataResponse(['message' => 'forbidden'], Http::STATUS_FORBIDDEN);
		}

		$upload = $this->request->getUploadedFile('file');
		if (self::exceedsUploadLimit($upload, (int)$this->request->getHeader('Content-Length'), Util::uploadLimit())) {
			return new DataResponse(
				['message' => 'too large', 'maxBytes' => is_finite(Util::uploadLimit()) ? (int)Util::uploadLimit() : null],
				Http::STATUS_REQUEST_ENTITY_TOO_LARGE,
			);
		}
		if (!is_array($upload) || !isset($upload['tmp_name']) || !is_uploaded_file($upload['tmp_name'])) {
			return new DataResponse(['message' => 'no file uploaded'], Http::STATUS_BAD_REQUEST);
		}

		$data = file_get_contents($upload['tmp_name']);
		if ($data === false) {
			return new DataResponse(['message' => 'unable to read upload'], Http::STATUS_BAD_REQUEST);
		}

		$assetId = $this->fileService->storeAsset($file, $kind, $data, (string)($upload['name'] ?? ''), (string)($upload['type'] ?? ''));

		return new DataResponse([
			'assetId' => $assetId,
			'kind' => $kind,
			// What the note stores as the src (clients that build notes
			// themselves, e.g. tools/apple-notes-import, use it as is).
			'url' => NoteFileService::assetUrl($this->urlGenerator->getWebroot(), $fileId, $kind, $assetId),
		], Http::STATUS_CREATED);
	}

	/**
	 * Whether PHP discarded the upload for its size. Above
	 * upload_max_filesize PHP keeps the entry with an error code; above
	 * post_max_size it drops the whole body, so there's no entry at all -
	 * only the request's Content-Length tells.
	 */
	public static function exceedsUploadLimit(mixed $upload, int $contentLength, int|float $limit): bool {
		if (is_array($upload)) {
			return in_array($upload['error'] ?? UPLOAD_ERR_OK, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true);
		}
		return $contentLength > $limit;
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function show(int $fileId, string $kind, string $assetId): Response {
		if (!in_array($kind, self::ALLOWED_KINDS, true)) {
			return new DataResponse(['message' => 'invalid kind'], Http::STATUS_BAD_REQUEST);
		}

		$file = $this->getOwnedFile($fileId);
		if ($file === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		// basename() blocks path traversal via a crafted assetId (e.g. "../content.json").
		$safeAssetId = basename($assetId);
		$data = $this->fileService->readBundleFile($file, "$kind/$safeAssetId");
		if ($data === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		$response = new DataDisplayResponse($data, Http::STATUS_OK, ['Content-Type' => $this->guessMimetype($safeAssetId)]);
		// Content-Disposition: attachment (not the mimetype itself) is what
		// actually matters here: a user-uploaded SVG can embed <script>/
		// event-handler XSS that only executes when a browser opens the
		// response as a top-level document - never when it's loaded via
		// <img src>, which is how AnnotatedImageView actually uses this
		// endpoint. Forcing "attachment" makes direct navigation to this
		// same-origin URL download the file instead of rendering it,
		// closing that path without breaking normal <img> rendering.
		// Must be set via addHeader() AFTER construction, not through the
		// constructor's $headers array: DataDisplayResponse's own
		// constructor unconditionally sets Content-Disposition to
		// 'inline; filename=""' after processing that array, silently
		// discarding a value passed in through it.
		$response->addHeader('Content-Disposition', NoteFileService::downloadContentDisposition($kind, $safeAssetId));
		$response->addHeader('X-Content-Type-Options', 'nosniff');
		$response->cacheFor(60 * 60 * 24 * 30, false, true);
		return $response;
	}

	private function getOwnedFile(int $fileId): ?File {
		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		$node = $userFolder->getById($fileId)[0] ?? null;
		return $node instanceof File ? $node : null;
	}





	private function guessMimetype(string $filename): string {
		return match (strtolower(pathinfo($filename, PATHINFO_EXTENSION))) {
			'png' => 'image/png',
			'jpg', 'jpeg' => 'image/jpeg',
			'webp' => 'image/webp',
			'svg' => 'image/svg+xml',
			'json' => 'application/json',
			// A file attachment (kind=attachment) can be any file type a
			// user picks - Content-Disposition: attachment (set in show()
			// below) is what actually matters for correct handling either
			// way, so this list only needs to cover common cases well
			// rather than exhaustively; anything else still downloads
			// correctly as application/octet-stream.
			'pdf' => 'application/pdf',
			'txt' => 'text/plain',
			'csv' => 'text/csv',
			'md' => 'text/markdown',
			'zip' => 'application/zip',
			'doc' => 'application/msword',
			'docx' => 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
			'xls' => 'application/vnd.ms-excel',
			'xlsx' => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
			'ppt' => 'application/vnd.ms-powerpoint',
			'pptx' => 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
			'mp3' => 'audio/mpeg',
			'mp4' => 'video/mp4',
			default => 'application/octet-stream',
		};
	}
}
