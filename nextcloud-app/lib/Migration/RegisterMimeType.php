<?php

declare(strict_types=1);

namespace OCA\NextNotes\Migration;

use OCA\NextNotes\Service\MimeTypeRegistry;
use OCP\Migration\IOutput;
use OCP\Migration\IRepairStep;

/**
 * Registers the .nnote file type (see MimeTypeRegistry). Runs on install
 * and after every update, so a mapping that got lost (a restored or
 * replaced config folder) comes back with the next update.
 */
class RegisterMimeType implements IRepairStep {
	public function __construct(
		private MimeTypeRegistry $registry,
	) {
	}

	public function getName(): string {
		return 'Register the .nnote file type';
	}

	public function run(IOutput $output): void {
		if ($this->registry->register()) {
			$output->info('.nnote is registered as ' . MimeTypeRegistry::MIME_TYPE);
			return;
		}
		$output->warning('Could not write ' . $this->registry->path() . ' - add the .nnote entry by hand (see the NextNotes admin settings).');
	}
}
