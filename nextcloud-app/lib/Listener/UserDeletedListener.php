<?php

declare(strict_types=1);

namespace OCA\NextNotes\Listener;

use OCA\NextNotes\Db\NoteMapper;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\User\Events\UserDeletedEvent;

/**
 * @template-implements IEventListener<UserDeletedEvent>
 *
 * Deleting an account removes its files without a delete event per file,
 * so NoteFileListener never hears of them: the note index kept rows of
 * files that no longer exist - and showed them to a new account created
 * later under the same name.
 */
class UserDeletedListener implements IEventListener {
	public function __construct(
		private NoteMapper $noteMapper,
	) {
	}

	public function handle(Event $event): void {
		if ($event instanceof UserDeletedEvent) {
			$this->noteMapper->deleteAllForUser($event->getUser()->getUID());
		}
	}
}
