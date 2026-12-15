<?php

declare(strict_types=1);

namespace OCA\NextNotes\Listener;

use OCA\NextNotes\Service\NextNotesConfig;
use OCP\AppFramework\Http\EmptyContentSecurityPolicy;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Security\CSP\AddContentSecurityPolicyEvent;

/**
 * @template-implements IEventListener<AddContentSecurityPolicyEvent>
 *
 * Nextcloud's default CSP only allows connect-src 'self'. A path-only
 * NEXTNOTES_COLLAB_WS_URL (e.g. "/hocuspocus", see wsUrl.ts) resolves to
 * the same origin behind the reverse proxy (docker/reverse-proxy/nginx.conf),
 * which 'self' already covers - no exception needed. A full ws(s):// URL
 * (e.g. an unproxied dev setup pointing directly at the sync-server's own
 * port) is a different origin and does need one.
 */
class CspListener implements IEventListener {
	public function __construct(
		private NextNotesConfig $config,
	) {
	}

	public function handle(Event $event): void {
		if (!$event instanceof AddContentSecurityPolicyEvent) {
			return;
		}

		$wsUrl = $this->config->collabWsUrl();
		if ($wsUrl === '' || str_starts_with($wsUrl, '/')) {
			return;
		}

		$csp = new EmptyContentSecurityPolicy();
		$csp->addAllowedConnectDomain($wsUrl);
		$event->addPolicy($csp);
	}
}
