<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

use OCA\NextNotes\Db\Note;
use OCA\NextNotes\Db\NoteMapper;
use OCP\AppFramework\Db\DoesNotExistException;

/**
 * Keeps oc_nextnotes_notes (a derived cache, see NoteMapper) in sync.
 * Always upserts by fileid — the .nnote file is the source of truth, this
 * table just makes listing/searching fast without opening every bundle.
 */
class NoteIndexService {
	public function __construct(
		private NoteMapper $mapper,
	) {
	}

	public function upsert(int $fileId, string $userId, string $title, string $excerpt, int $updatedAt, string $folder = '/Notes', bool $hasCollab = false): Note {
		try {
			$note = $this->mapper->findByFileId($fileId);
		} catch (DoesNotExistException) {
			$note = new Note();
			$note->setFileid($fileId);
			$note->setUserId($userId);
			$note->setPinned(false);
			$note->setSortOrder(0);
		}

		$note->setTitle($title);
		$note->setExcerpt($excerpt);
		$note->setUpdatedAt($updatedAt);
		$note->setFolder($folder);
		$note->setHasCollab($hasCollab);
		$note->setIndexedAt(time());

		return $note->getId() === null ? $this->mapper->insert($note) : $this->mapper->update($note);
	}
}
