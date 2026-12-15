<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Service\MimeTypeRegistry;
use OCA\NextNotes\Service\NextNotesConfig;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\DataResponse;
use OCP\IL10N;
use OCP\IRequest;

/**
 * Saves what Settings\AdminSettings shows. No NoAdminRequired attribute
 * on purpose: every method here is for administrators only.
 */
class AdminController extends Controller {
	public function __construct(
		string $appName,
		IRequest $request,
		private NextNotesConfig $config,
		private MimeTypeRegistry $mimeTypes,
		private IL10N $l10n,
	) {
		parent::__construct($appName, $request);
	}

	public function saveUrl(string $collabWsUrl): DataResponse {
		$url = trim($collabWsUrl);
		if (!NextNotesConfig::isValidCollabWsUrl($url)) {
			return new DataResponse(
				// Shown as is by the settings page (web/src/admin.ts).
				['message' => $this->l10n->t('Enter a path on this server such as /notes-sync, or a full address starting with wss://.')],
				Http::STATUS_BAD_REQUEST,
			);
		}
		$this->config->setCollabWsUrl($url);
		return new DataResponse(['collabWsUrl' => $url]);
	}

	/**
	 * Creates a new shared secret and returns it this one time, for the
	 * administrator to give to the sync server. It is never sent again.
	 */
	public function newSecret(): DataResponse {
		$secret = bin2hex(random_bytes(32));
		$this->config->setSharedSecret($secret);
		return new DataResponse(['sharedSecret' => $secret]);
	}

	public function registerFileType(): DataResponse {
		return new DataResponse(['fileTypeRegistered' => $this->mimeTypes->register()]);
	}
}
