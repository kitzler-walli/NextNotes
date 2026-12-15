<?php

declare(strict_types=1);

namespace OCA\NextNotes\Listener;

use OCA\NextNotes\Service\NextNotesConfig;
use OCA\Files\Event\LoadAdditionalScriptsEvent;
use OCA\NextNotes\AppInfo\Application;
use OCP\AppFramework\Services\IInitialState;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Util;

/**
 * @template-implements IEventListener<LoadAdditionalScriptsEvent>
 *
 * registerHandler() (see web/src/viewer-integration.ts) must run before the
 * Viewer app initializes, which is exactly what addInitScript() guarantees
 * — see @nextcloud/viewer's registerHandler docblock.
 */
class LoadViewerScript implements IEventListener {
	public function __construct(
		private IInitialState $initialState,
		private NextNotesConfig $config,
	) {
	}

	public function handle(Event $event): void {
		if (!$event instanceof LoadAdditionalScriptsEvent) {
			return;
		}

		$this->initialState->provideInitialState('collabWsUrl', $this->config->collabWsUrl());
		Util::addInitScript(Application::APP_ID, 'nextnotes-viewer');
	}
}
