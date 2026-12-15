<?php

declare(strict_types=1);

namespace OCA\NextNotes\Settings;

use OCA\NextNotes\AppInfo\Application;
use OCA\NextNotes\Service\MimeTypeRegistry;
use OCA\NextNotes\Service\NextNotesConfig;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\AppFramework\Services\IInitialState;
use OCP\Settings\ISettings;
use OCP\Util;

/**
 * Administration settings -> NextNotes: where the sync server is and the
 * secret it shares with this app, with a check of each part of the setup.
 */
class AdminSettings implements ISettings {
	public function __construct(
		private NextNotesConfig $config,
		private MimeTypeRegistry $mimeTypes,
		private IInitialState $initialState,
	) {
	}

	public function getForm(): TemplateResponse {
		$this->initialState->provideInitialState('admin', [
			'collabWsUrl' => $this->config->collabWsUrl(),
			'hasSecret' => $this->config->sharedSecret() !== '',
			'fileTypeRegistered' => $this->mimeTypes->isRegistered(),
			'fileTypePath' => $this->mimeTypes->path(),
		]);
		Util::addScript(Application::APP_ID, 'nextnotes-admin');

		return new TemplateResponse(Application::APP_ID, 'admin');
	}

	public function getSection(): string {
		return Application::APP_ID;
	}

	public function getPriority(): int {
		return 10;
	}
}
