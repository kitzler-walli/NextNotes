<?php

declare(strict_types=1);

namespace OCA\NextNotes\Command;

use OCA\NextNotes\Db\NoteMapper;
use OCA\NextNotes\Service\DocumentTextExtractor;
use OCA\NextNotes\Service\NoteFileService;
use OCA\NextNotes\Service\NoteIndexService;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Files\IRootFolder;
use OCP\IUserManager;
use Symfony\Component\Console\Command\Command;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * Rebuilds oc_nextnotes_notes by rescanning .nnote files — the concrete
 * proof that the index table is derived, not authoritative, and the
 * disaster-recovery path if it ever gets out of sync.
 */
class ReindexCommand extends Command {
	public function __construct(
		private IUserManager $userManager,
		private IRootFolder $rootFolder,
		private NoteFileService $fileService,
		private NoteMapper $noteMapper,
		private NoteIndexService $indexService,
		private DocumentTextExtractor $textExtractor,
	) {
		parent::__construct();
	}

	protected function configure(): void {
		$this->setName('nextnotes:reindex')
			->setDescription('Rebuild the NextNotes note index by rescanning .nnote files')
			->addOption('user', null, InputOption::VALUE_REQUIRED, 'Limit to a single user id');
	}

	protected function execute(InputInterface $input, OutputInterface $output): int {
		$targetUser = $input->getOption('user');
		$userIds = $targetUser !== null ? [$targetUser] : $this->collectUserIds();

		foreach ($userIds as $userId) {
			$this->reindexUser($userId, $output);
		}

		return 0;
	}

	/** @return string[] */
	private function collectUserIds(): array {
		$ids = [];
		$this->userManager->callForSeenUsers(function ($user) use (&$ids): void {
			$ids[] = $user->getUID();
		});
		return $ids;
	}

	private function reindexUser(string $userId, OutputInterface $output): void {
		$userFolder = $this->rootFolder->getUserFolder($userId);
		$found = [];

		foreach ($this->findNoteFiles($userFolder) as $file) {
			// A share mounts into the recipient's own folder tree too, so
			// without this check a note shared with $userId would get
			// reindexed under them as well - the index is keyed by fileid
			// alone (see NoteMapper), so that upsert would silently steal
			// the row's user_id from the actual owner.
			if ($file->getOwner()?->getUID() !== $userId) {
				continue;
			}
			$content = $this->fileService->readContent($file);
			[$title, $excerpt] = $this->textExtractor->extract($content);
			$folderPath = $this->fileService->relativeFolderPath($file, $userFolder);
			$this->indexService->upsert($file->getId(), $userId, $title, $excerpt, $file->getMTime(), $folderPath);
			$found[] = $file->getId();
			$output->writeln(sprintf('Indexed %s (fileid %d)', $file->getPath(), $file->getId()));
		}

		foreach ($this->noteMapper->findAllForUser($userId) as $note) {
			if (!in_array($note->getFileid(), $found, true)) {
				$this->noteMapper->deleteByFileId($note->getFileid());
				$output->writeln(sprintf('Removed stale index row for fileid %d', $note->getFileid()));
			}
		}
	}

	/** @return iterable<File> */
	private function findNoteFiles(Folder $folder): iterable {
		foreach ($folder->getDirectoryListing() as $node) {
			if ($node instanceof Folder) {
				yield from $this->findNoteFiles($node);
				continue;
			}
			if ($node instanceof File && str_ends_with($node->getName(), '.nnote')) {
				yield $node;
			}
		}
	}
}
