<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Service\NoteFileService;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\DataDisplayResponse;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\Http\Response;
use OCP\AppFramework\PublicShareController;
use OCP\Constants;
use OCP\Files\File;
use OCP\IRequest;
use OCP\ISession;
use OCP\Share\Exceptions\ShareNotFound;
use OCP\Share\IManager;
use OCP\Share\IShare;

/**
 * Serves .nnote bundle assets (images, annotation shapes, file attachments) for an
 * anonymous public-share visitor - resolved entirely from the share
 * token, since there's no logged-in user's own folder to resolve a
 * fileId against the way AssetController does. Deliberately scoped to
 * whatever single file the token's own share points at (no separate
 * fileId in the route) so a token can never be used to fetch another
 * note's assets - the token itself is both the auth and the addressing.
 *
 * A PublicShareController, so Nextcloud's own middleware applies the
 * rules of a public link before show() runs: link sharing enabled, a
 * valid token, and - for a password-protected link - the password
 * entered in this session on the share page. Anything else is a 404,
 * throttled like a failed login.
 */
class PublicAssetController extends PublicShareController {
	private const ALLOWED_KINDS = ['asset', 'shapes', 'attachment'];

	private ?IShare $share = null;

	public function __construct(
		string $appName,
		IRequest $request,
		ISession $session,
		private IManager $shareManager,
		private NoteFileService $fileService,
	) {
		parent::__construct($appName, $request, $session);
	}

	public function isValidToken(): bool {
		try {
			$this->share = $this->shareManager->getShareByToken($this->getToken());
		} catch (ShareNotFound) {
			return false;
		}
		return true;
	}

	protected function isPasswordProtected(): bool {
		return $this->share?->getPassword() !== null;
	}

	protected function getPasswordHash(): ?string {
		return $this->share?->getPassword();
	}

	#[PublicPage]
	#[NoCSRFRequired]
	public function show(string $token, string $kind, string $assetId): Response {
		if (!in_array($kind, self::ALLOWED_KINDS, true)) {
			return new DataResponse(['message' => 'invalid kind'], Http::STATUS_BAD_REQUEST);
		}

		// Set by isValidToken(), which the public share middleware calls
		// before this method.
		$share = $this->share;
		if ($share === null || !($share->getPermissions() & Constants::PERMISSION_READ)) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		$node = $share->getNode();
		if (!$node instanceof File || $node->getMimetype() !== 'application/x-nextnotes') {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		// basename() blocks path traversal via a crafted assetId (e.g. "../content.json").
		$safeAssetId = basename($assetId);
		$data = $this->fileService->readBundleFile($node, "$kind/$safeAssetId");
		if ($data === null) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		$response = new DataDisplayResponse($data, Http::STATUS_OK, ['Content-Type' => $this->guessMimetype($safeAssetId)]);
		// Content-Disposition: attachment (not the mimetype itself) is what
		// actually matters here: a user-uploaded SVG can embed <script>/
		// event-handler XSS that only executes when a browser opens the
		// response as a top-level document - never when it's loaded via
		// <img src>, which is how PublicAnnotatedImageView actually uses
		// this endpoint. Forcing "attachment" makes direct navigation to
		// this same-origin URL download the file instead of rendering it.
		// This matters even more here than on the authenticated
		// AssetController: this endpoint is reachable by anyone with the
		// share link, no login required.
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

	private function guessMimetype(string $filename): string {
		return match (strtolower(pathinfo($filename, PATHINFO_EXTENSION))) {
			'png' => 'image/png',
			'jpg', 'jpeg' => 'image/jpeg',
			'webp' => 'image/webp',
			'svg' => 'image/svg+xml',
			'json' => 'application/json',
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
