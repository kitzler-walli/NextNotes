<?php

declare(strict_types=1);

namespace OCA\NextNotes\Migration;

use Closure;
use OCP\DB\ISchemaWrapper;
use OCP\Migration\IOutput;
use OCP\Migration\SimpleMigrationStep;

/**
 * Creates oc_nextnotes_notes — a derived/rebuildable cache of note metadata
 * (title, excerpt, pinned, ...) keyed by Nextcloud's own filecache fileid.
 * Never authoritative: see Command\ReindexCommand, which rebuilds it by
 * rescanning .nnote files.
 */
class Version010000Date00000000000001 extends SimpleMigrationStep {
	public function changeSchema(IOutput $output, Closure $schemaClosure, array $options): ?ISchemaWrapper {
		/** @var ISchemaWrapper $schema */
		$schema = $schemaClosure();

		if (!$schema->hasTable('nextnotes_notes')) {
			$table = $schema->createTable('nextnotes_notes');
			$table->addColumn('id', 'bigint', [
				'autoincrement' => true,
				'notnull' => true,
			]);
			$table->addColumn('fileid', 'bigint', [
				'notnull' => true,
			]);
			$table->addColumn('user_id', 'string', [
				'notnull' => true,
				'length' => 64,
			]);
			$table->addColumn('title', 'string', [
				'notnull' => false,
				'length' => 255,
			]);
			$table->addColumn('excerpt', 'text', [
				'notnull' => false,
			]);
			$table->addColumn('pinned', 'boolean', [
				'notnull' => true,
				'default' => false,
			]);
			$table->addColumn('color', 'string', [
				'notnull' => false,
				'length' => 32,
			]);
			$table->addColumn('has_collab', 'boolean', [
				'notnull' => true,
				'default' => false,
			]);
			$table->addColumn('sort_order', 'integer', [
				'notnull' => true,
				'default' => 0,
			]);
			$table->addColumn('updated_at', 'bigint', [
				'notnull' => true,
				'default' => 0,
			]);
			$table->addColumn('indexed_at', 'bigint', [
				'notnull' => true,
				'default' => 0,
			]);

			$table->setPrimaryKey(['id']);
			$table->addUniqueIndex(['fileid'], 'nextnotes_fileid_uniq');
			$table->addIndex(['user_id', 'pinned', 'sort_order'], 'nextnotes_user_pin_sort');
			$table->addIndex(['user_id', 'updated_at'], 'nextnotes_user_updated');
		}

		return $schema;
	}
}
