<?php

declare(strict_types=1);

namespace OCA\NextNotes\Db;

use OCP\AppFramework\Db\QBMapper;
use OCP\DB\QueryBuilder\IQueryBuilder;
use OCP\IDBConnection;

/**
 * @template-extends QBMapper<Note>
 */
class NoteMapper extends QBMapper {
	public function __construct(IDBConnection $db) {
		parent::__construct($db, 'nextnotes_notes', Note::class);
	}

	public function findByFileId(int $fileId): Note {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('fileid', $qb->createNamedParameter($fileId, IQueryBuilder::PARAM_INT)));
		return $this->findEntity($qb);
	}

	/** @return Note[] */
	public function findAllForUser(string $userId): array {
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('user_id', $qb->createNamedParameter($userId)))
			->orderBy('pinned', 'DESC')
			->addOrderBy('sort_order', 'ASC')
			->addOrderBy('updated_at', 'DESC');
		return $this->findEntities($qb);
	}

	/** @param int[] $fileIds
	 * @return Note[] */
	public function findByFileIds(array $fileIds): array {
		if ($fileIds === []) {
			return [];
		}
		$qb = $this->db->getQueryBuilder();
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->in('fileid', $qb->createNamedParameter($fileIds, IQueryBuilder::PARAM_INT_ARRAY)));
		return $this->findEntities($qb);
	}

	public function deleteByFileId(int $fileId): void {
		$qb = $this->db->getQueryBuilder();
		$qb->delete($this->getTableName())
			->where($qb->expr()->eq('fileid', $qb->createNamedParameter($fileId, IQueryBuilder::PARAM_INT)));
		$qb->executeStatement();
	}

	/**
	 * Notes whose folder is exactly $prefix, or nested under it
	 * (folder = "$prefix/...") - used by notebook rename/delete, where a
	 * notebook can itself have arbitrary subfolders if the user created
	 * them via the Files app directly (this app's own UI never nests
	 * notebooks, but a rename/delete still has to account for anything a
	 * reindex would have picked up).
	 *
	 * @return Note[]
	 */
	private function findByFolderPrefix(string $userId, string $prefix): array {
		$qb = $this->db->getQueryBuilder();
		$escapedPrefix = $this->db->escapeLikeParameter($prefix);
		$qb->select('*')
			->from($this->getTableName())
			->where($qb->expr()->eq('user_id', $qb->createNamedParameter($userId)))
			->andWhere($qb->expr()->orX(
				$qb->expr()->eq('folder', $qb->createNamedParameter($prefix)),
				$qb->expr()->like('folder', $qb->createNamedParameter($escapedPrefix . '/%')),
			));
		return $this->findEntities($qb);
	}

	/**
	 * Rewrites every affected note's cached folder in place after a
	 * notebook rename - without this, the sidebar would keep showing
	 * renamed-away notes under their old notebook heading until their next
	 * checkpoint (or a full occ nextnotes:reindex) happened to run.
	 */
	public function renameFolderPrefix(string $userId, string $oldPrefix, string $newPrefix): void {
		foreach ($this->findByFolderPrefix($userId, $oldPrefix) as $note) {
			$note->setFolder(self::rewriteFolder($note->getFolder(), $oldPrefix, $newPrefix));
			$this->update($note);
		}
	}

	/**
	 * Rewrites a single note's cached folder after its notebook (or an
	 * ancestor of it) was renamed from $oldPrefix to $newPrefix - $folder
	 * is assumed to already be exactly $oldPrefix or nested under it (that
	 * match is done by findByFolderPrefix()'s own SQL, not here). Pulled
	 * out as its own pure function so the actual rewrite logic can be unit
	 * tested without a database.
	 */
	public static function rewriteFolder(string $folder, string $oldPrefix, string $newPrefix): string {
		return $folder === $oldPrefix ? $newPrefix : $newPrefix . substr($folder, strlen($oldPrefix));
	}

	/** Removes index rows for every note under $prefix - used when a
	 * notebook is deleted (the notes themselves move to trash along with
	 * their now-deleted parent folder; this just stops them appearing in
	 * "My notes" until/unless they're restored). */
	public function deleteByFolderPrefix(string $userId, string $prefix): void {
		foreach ($this->findByFolderPrefix($userId, $prefix) as $note) {
			$this->delete($note);
		}
	}

	/** Removes every index row of a user - their account was deleted, and
	 * their files with it (see Listener\UserDeletedListener). */
	public function deleteAllForUser(string $userId): void {
		$qb = $this->db->getQueryBuilder();
		$qb->delete($this->getTableName())
			->where($qb->expr()->eq('user_id', $qb->createNamedParameter($userId)));
		$qb->executeStatement();
	}
}
