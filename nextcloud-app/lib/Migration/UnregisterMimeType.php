<?php

declare(strict_types=1);

namespace OCA\NextNotes\Migration;

use OCA\NextNotes\Service\MimeTypeRegistry;
use OCP\Migration\IOutput;
use OCP\Migration\IRepairStep;

/**
 * Uninstall: takes NextNotes' entry back out of config/mimetypemapping.json.
 * The notes themselves are the users' files and stay where they are.
 */
class UnregisterMimeType implements IRepairStep {
	public function __construct(
		private MimeTypeRegistry $registry,
	) {
	}

	public function getName(): string {
		return 'Remove the .nnote file type';
	}

	public function run(IOutput $output): void {
		if (!$this->registry->unregister()) {
			$output->warning('Could not write ' . $this->registry->path() . ' - remove the .nnote entry by hand.');
		}
	}
}
