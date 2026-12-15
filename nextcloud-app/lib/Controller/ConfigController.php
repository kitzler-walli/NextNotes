<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\Service\NextNotesConfig;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\DataResponse;
use OCP\AppFramework\OCSController;
use OCP\IRequest;
use OCP\IURLGenerator;
use OCP\IUserSession;

/**
 * Client bootstrap data for apps that don't run inside a Nextcloud page
 * (the native Apple app, later Android) and so can't read the initial
 * state PageController provides - most importantly where the
 * collaboration WebSocket lives, as an absolute URL.
 */
class ConfigController extends OCSController {
	public function __construct(
		string $appName,
		IRequest $request,
		private IURLGenerator $urlGenerator,
		private IUserSession $userSession,
		private NextNotesConfig $config,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	public function show(): DataResponse {
		$user = $this->userSession->getUser();
		return new DataResponse([
			'collabWsUrl' => self::absoluteWsUrl($this->config->collabWsUrl(), $this->urlGenerator->getAbsoluteURL('/')),
			'user' => [
				'uid' => $user?->getUID(),
				'displayName' => $user?->getDisplayName(),
			],
			// false until an administrator has entered the sync server's
			// address and secret - notes can't be opened before that.
			'configured' => $this->config->isConfigured(),
			'apiVersion' => 1,
		]);
	}

	/**
	 * NEXTNOTES_COLLAB_WS_URL is either a full ws(s):// URL or a path on
	 * this server behind the reverse proxy (e.g. "/hocuspocus") - resolve
	 * the latter against the server's own absolute base URL.
	 */
	public static function absoluteWsUrl(string $configured, string $absoluteBase): string {
		if ($configured === '' || !str_starts_with($configured, '/')) {
			return $configured;
		}
		$parts = parse_url($absoluteBase);
		$scheme = ($parts['scheme'] ?? 'http') === 'https' ? 'wss' : 'ws';
		$port = isset($parts['port']) ? ':' . $parts['port'] : '';
		return $scheme . '://' . ($parts['host'] ?? 'localhost') . $port . $configured;
	}
}
