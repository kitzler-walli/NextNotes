<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Service\CollabTokenService;
use OCA\NextNotes\Service\NextNotesConfig;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\OCSController;
use OCP\Constants;
use OCP\Files\File;
use OCP\Files\IRootFolder;
use OCP\IRequest;

class CollabTokenController extends OCSController {
	public function __construct(
		string $appName,
		IRequest $request,
		private IRootFolder $rootFolder,
		private CollabTokenService $tokenService,
		private NextNotesConfig $config,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	public function create(int $fileId): DataResponse {
		if (!$this->config->isConfigured()) {
			return new DataResponse(['message' => 'NextNotes is not set up on this server yet'], Http::STATUS_SERVICE_UNAVAILABLE);
		}

		$userFolder = $this->rootFolder->getUserFolder($this->userId);
		$node = $userFolder->getById($fileId)[0] ?? null;
		if (!$node instanceof File) {
			return new DataResponse(['message' => 'not found'], Http::STATUS_NOT_FOUND);
		}

		$permission = ($node->getPermissions() & Constants::PERMISSION_UPDATE) ? 'write' : 'read';
		$token = $this->tokenService->issueToken($this->userId, $fileId, $permission);

		return new DataResponse(['token' => $token, 'permission' => $permission]);
	}
}
