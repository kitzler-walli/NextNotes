<?php

declare(strict_types=1);

namespace OCA\NextNotes\Controller;

use OCA\NextNotes\AppInfo\Application;
use OCA\NextNotes\Service\NextNotesConfig;
use OCA\Viewer\Event\LoadViewer;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http;
use OCP\AppFramework\Http\Attribute\PublicPage;
use OCP\AppFramework\Http\DataDisplayResponse;
use OCP\AppFramework\Http\EmptyContentSecurityPolicy;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\AppFramework\Services\IInitialState;
use OCP\EventDispatcher\IEventDispatcher;
use OCP\IGroupManager;
use OCP\IRequest;
use OCP\IURLGenerator;
use OCP\Util;

class PageController extends Controller {
	public function __construct(
		string $appName,
		IRequest $request,
		private IInitialState $initialState,
		private NextNotesConfig $config,
		private IEventDispatcher $eventDispatcher,
		private IGroupManager $groupManager,
		private IURLGenerator $urlGenerator,
		private ?string $userId,
	) {
		parent::__construct($appName, $request);
	}

	#[NoAdminRequired]
	#[NoCSRFRequired]
	public function index(): TemplateResponse {
		// CSS ships bundled inside the JS (style-loader, per the shared
		// Nextcloud webpack config's rules.js) and is injected at runtime,
		// so there's no separate stylesheet to load here.
		Util::addScript(Application::APP_ID, 'nextnotes-main');
		$this->initialState->provideInitialState('collabWsUrl', $this->config->collabWsUrl());
		// Until an administrator has set the app up, the page shows how
		// to instead of the notes (web/src/setupNotice.ts).
		$isAdmin = $this->userId !== null && $this->groupManager->isAdmin($this->userId);
		$this->initialState->provideInitialState('setup', [
			'configured' => $this->config->isConfigured(),
			'adminSettingsUrl' => $isAdmin ? $this->urlGenerator->linkToRoute('settings.AdminSettings.index', ['section' => Application::APP_ID]) : null,
		]);
		// Nextcloud's Viewer plus the handlers viewer apps register with it
		// (PDF viewer, images, videos...), for previewing attachments - see
		// web/src/extensions/fileAttachment/attachmentPreview.ts.
		if (class_exists(LoadViewer::class)) {
			$this->eventDispatcher->dispatchTyped(new LoadViewer());
		}

		return new TemplateResponse(Application::APP_ID, 'main');
	}

	/**
	 * The service worker (web/src/sw.ts), served from the app's own route
	 * rather than /apps/nextnotes/js/ so it can control the whole app
	 * (/apps/nextnotes/, or /index.php/apps/nextnotes/ without pretty URLs).
	 * Public and uncached: it contains no user data, and browsers must be
	 * able to fetch updates to it on every visit.
	 */
	#[PublicPage]
	#[NoCSRFRequired]
	public function serviceWorker(): DataDisplayResponse {
		$script = @file_get_contents(__DIR__ . '/../../js/nextnotes-sw.js');
		if ($script === false) {
			return new DataDisplayResponse('', Http::STATUS_NOT_FOUND);
		}
		$response = new DataDisplayResponse($script, Http::STATUS_OK, [
			'Content-Type' => 'text/javascript; charset=utf-8',
			'Cache-Control' => 'no-cache',
			// The script is registered at /index.php/apps/nextnotes/sw.js
			// (see web/src/pwa.ts), which would limit its scope to that
			// path; this lets it control the app at /apps/nextnotes/ too.
			'Service-Worker-Allowed' => '/',
		]);
		// A service worker runs under the CSP of its own script response.
		// Nextcloud's default for plain responses is `default-src 'none'`,
		// which blocks every fetch() the worker makes - it needs to reach
		// this server (and nothing else).
		$csp = new EmptyContentSecurityPolicy();
		$csp->addAllowedConnectDomain("'self'");
		$response->setContentSecurityPolicy($csp);
		return $response;
	}
}
