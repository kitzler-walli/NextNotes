<?php

declare(strict_types=1);

namespace OCA\NextNotes\AppInfo;

use OCP\AppFramework\App;
use OCP\AppFramework\Bootstrap\IBootContext;
use OCP\AppFramework\Bootstrap\IBootstrap;
use OCP\AppFramework\Bootstrap\IRegistrationContext;
use OCA\Files\Event\LoadAdditionalScriptsEvent;
use OCA\NextNotes\Listener\CspListener;
use OCA\NextNotes\Listener\LoadViewerScript;
use OCA\NextNotes\Listener\NoteFileListener;
use OCA\NextNotes\Listener\UserDeletedListener;
use OCA\NextNotes\Preview\NNoteProvider;
use OCA\NextNotes\Share\PublicShareTemplateProvider;
use OCP\Files\Events\Node\NodeCopiedEvent;
use OCP\Files\Events\Node\NodeCreatedEvent;
use OCP\Files\Events\Node\NodeDeletedEvent;
use OCP\Files\Events\Node\NodeRenamedEvent;
use OCP\Files\Events\Node\NodeWrittenEvent;
use OCP\IUserSession;
use OCP\Security\CSP\AddContentSecurityPolicyEvent;
use OCP\User\Events\UserDeletedEvent;
use Psr\Container\ContainerInterface;

class Application extends App implements IBootstrap {
	public const APP_ID = 'nextnotes';

	public function __construct() {
		parent::__construct(self::APP_ID);
	}

	public function register(IRegistrationContext $context): void {
		$context->registerService('userId', function (ContainerInterface $c): ?string {
			return $c->get(IUserSession::class)->getUser()?->getUID();
		});

		$context->registerPreviewProvider(NNoteProvider::class, '/application\/x-nextnotes/');

		$context->registerEventListener(LoadAdditionalScriptsEvent::class, LoadViewerScript::class);
		$context->registerEventListener(AddContentSecurityPolicyEvent::class, CspListener::class);
		// Note index in step with changes made in Files/WebDAV/sync clients.
		foreach ([NodeDeletedEvent::class, NodeRenamedEvent::class, NodeCopiedEvent::class, NodeCreatedEvent::class, NodeWrittenEvent::class, \OCA\Files_Trashbin\Events\NodeRestoredEvent::class] as $event) {
			$context->registerEventListener($event, NoteFileListener::class);
		}

		$context->registerEventListener(UserDeletedEvent::class, UserDeletedListener::class);

		$context->registerPublicShareTemplateProvider(PublicShareTemplateProvider::class);
	}

	public function boot(IBootContext $context): void {
	}
}
