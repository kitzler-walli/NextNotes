<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Db\NoteMapper;
use PHPUnit\Framework\TestCase;

/**
 * Covers NoteMapper::rewriteFolder() only - the one piece of real logic in
 * an otherwise-thin QBMapper subclass, pulled out as a pure static method
 * specifically so it's testable without a database (see its own docblock).
 * The DB-touching read/write methods around it are exercised by the e2e
 * suite's notebook rename/delete tests instead.
 */
class NoteMapperTest extends TestCase {
	public function testExactPrefixMatchIsReplacedWholesale(): void {
		$this->assertSame('/Notes/New Name', NoteMapper::rewriteFolder('/Notes/Old Name', '/Notes/Old Name', '/Notes/New Name'));
	}

	public function testNestedFolderKeepsItsSuffixAfterThePrefix(): void {
		$this->assertSame(
			'/Notes/New Name/Sub Folder',
			NoteMapper::rewriteFolder('/Notes/Old Name/Sub Folder', '/Notes/Old Name', '/Notes/New Name'),
		);
	}

	public function testDeeplyNestedFolderKeepsEveryLevel(): void {
		$this->assertSame(
			'/Notes/New/A/B/C',
			NoteMapper::rewriteFolder('/Notes/Old/A/B/C', '/Notes/Old', '/Notes/New'),
		);
	}

	public function testRootNotebookRenameToADeeperPath(): void {
		$this->assertSame('/Notes/Archive/2026', NoteMapper::rewriteFolder('/Notes', '/Notes', '/Notes/Archive/2026'));
	}
}
