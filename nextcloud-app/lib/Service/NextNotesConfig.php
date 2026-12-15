<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

use OCP\IAppConfig;

/**
 * NextNotes' two deployment settings, set in Administration settings ->
 * NextNotes (Settings\AdminSettings) or with occ:
 *
 *   occ config:app:set nextnotes collab_ws_url --value="/hocuspocus"
 *   occ config:app:set nextnotes shared_secret --value="<random>" --sensitive
 *
 * - collab_ws_url: where browsers reach the sync-server - a path on this
 *   server behind the reverse proxy (e.g. "/hocuspocus"), or a full
 *   wss:// URL.
 * - shared_secret: shared with the sync-server (its NEXTNOTES_SHARED_SECRET)
 *   to sign collaboration tokens and authenticate its internal calls.
 *
 * Environment variables of the same meaning (NEXTNOTES_COLLAB_WS_URL,
 * NEXTNOTES_SHARED_SECRET) are the fallback - that's how the Docker dev
 * setup configures them.
 */
class NextNotesConfig {
	public function __construct(
		private IAppConfig $appConfig,
	) {
	}

	public function collabWsUrl(): string {
		return $this->value('collab_ws_url', 'NEXTNOTES_COLLAB_WS_URL');
	}

	public function sharedSecret(): string {
		return $this->value('shared_secret', 'NEXTNOTES_SHARED_SECRET');
	}

	/** Both settings present - without them no note can be opened. */
	public function isConfigured(): bool {
		return $this->collabWsUrl() !== '' && $this->sharedSecret() !== '';
	}

	public function setCollabWsUrl(string $url): void {
		$this->appConfig->setValueString('nextnotes', 'collab_ws_url', $url);
	}

	public function setSharedSecret(string $secret): void {
		$this->appConfig->setValueString('nextnotes', 'shared_secret', $secret, sensitive: true);
	}

	/**
	 * Empty (not set up), a path on this server ("/notes-sync"), or a
	 * full ws(s):// address.
	 */
	public static function isValidCollabWsUrl(string $url): bool {
		if ($url === '') {
			return true;
		}
		if (preg_match('/\s/', $url) === 1) {
			return false;
		}
		if (str_starts_with($url, '/')) {
			return !str_starts_with($url, '//');
		}
		$scheme = parse_url($url, PHP_URL_SCHEME);
		return in_array($scheme, ['ws', 'wss'], true) && is_string(parse_url($url, PHP_URL_HOST));
	}

	private function value(string $key, string $envName): string {
		$configured = $this->appConfig->getValueString('nextnotes', $key, '');
		if ($configured !== '') {
			return $configured;
		}
		$env = getenv($envName);
		return $env === false ? '' : $env;
	}
}
