<?php

declare(strict_types=1);

namespace OCA\NextNotes\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Adds `folder` (the note's parent folder path, relative to its owner's own
 * user folder, e.g. "/Notes" or "/Notes/Personal") to oc_nextnotes_notes -
 * a notebook is just a folder, so this is what lets the UI group notes by
 * notebook without resolving every note's path on every list request.
 * Like every other column here, it's a derived cache (see
 * Command\ReindexCommand) - the folder a .nnote file actually lives in on
 * disk remains the source of truth.
 */
class Version010000Date00000000000002 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		$table = $schema->getTable('nextnotes_notes');
		if (!$table->hasColumn('folder')) {
			$table->addColumn('folder', 'string', [
				'notnull' => true,
				'length' => 4000,
				'default' => '/Notes',
			]);
			$table->addIndex(['user_id', 'folder'], 'nextnotes_user_folder');
		}

		return $schema;
	}
}
