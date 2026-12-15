<?php

declare(strict_types=1);

namespace OCA\NextNotes\Listener;

use OCA\Files_Trashbin\Events\NodeRestoredEvent;
use OCA\NextNotes\Service\NoteIndexSync;
use OCP\EventDispatcher\Event;
use OCP\EventDispatcher\IEventListener;
use OCP\Files\Events\Node\NodeCopiedEvent;
use OCP\Files\Events\Node\NodeCreatedEvent;
use OCP\Files\Events\Node\NodeDeletedEvent;
use OCP\Files\Events\Node\NodeRenamedEvent;
use OCP\Files\Events\Node\NodeWrittenEvent;
use OCP\Files\File;
use OCP\Files\Folder;

/**
 * Updates the note index for .nnote files and notebook folders changed
 * outside NextNotes: deleted (also to the trash), moved/renamed, copied,
 * restored from the trash, uploaded. Without this the note list kept
 * showing notes deleted in the Files app until `occ nextnotes:reindex`.
 *
 * Writes to existing notes are left alone - NextNotes indexes its own
 * saves, and re-reading every checkpoint here would be costly.
 *
 * @template-implements IEventListener<Event>
 */
class NoteFileListener implements IEventListener {
	public function __construct(
		private NoteIndexSync $sync,
	) {
	}

	public function handle(Event $event): void {
		if ($event instanceof NodeDeletedEvent) {
			$node = $event->getNode();
			if (NoteIndexSync::isNote($node)) {
				$this->sync->removeDeleted($node->getId(), $node->getPath());
			} else {
				// A deleted folder arrives as a NonExistingFile (it's gone,
				// so Nextcloud can't tell it was a folder) - any other path
				// may have been a notebook; for a plain file this matches nothing.
				$this->sync->removeFolder($node->getPath());
			}
			return;
		}

		if ($event instanceof NodeRenamedEvent || $event instanceof NodeCopiedEvent || $event instanceof NodeRestoredEvent) {
			$target = $event->getTarget();
			if ($target instanceof Folder) {
				$this->sync->indexFolder($target);
			} elseif (NoteIndexSync::isNote($target)) {
				$this->sync->indexFile($target);
			} elseif ($event instanceof NodeRenamedEvent && NoteIndexSync::isNote($event->getSource())) {
				// Renamed to something that isn't a note any more.
				$this->sync->forget($target->getId());
			}
			return;
		}

		if ($event instanceof NodeCreatedEvent || $event instanceof NodeWrittenEvent) {
			$node = $event->getNode();
			if ($node instanceof File) {
				$this->sync->indexIfNew($node);
			}
		}
	}
}
