<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Service\NotebookPaths;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class NotebookPathsTest extends TestCase {
	public function testAcceptsTheRootAndNestedNotebooks(): void {
		$this->assertSame('/Notes', NotebookPaths::normalize('/Notes'));
		$this->assertSame('/Notes/Work', NotebookPaths::normalize('/Notes/Work/'));
		$this->assertSame('/Notes/Work/Clients/ACME', NotebookPaths::normalize(' /Notes/Work/Clients/ACME '));
	}

	#[DataProvider('invalidPaths')]
	public function testRejectsPathsOutsideNotes(string $path): void {
		$this->assertNull(NotebookPaths::normalize($path));
	}

	public static function invalidPaths(): array {
		return [
			'other folder' => ['/Documents'],
			'prefix trick' => ['/NotesX/a'],
			'parent segment' => ['/Notes/../Documents'],
			'current segment' => ['/Notes/./a'],
			'empty segment' => ['/Notes//a'],
			'relative' => ['Notes/a'],
			'too deep' => ['/Notes' . str_repeat('/x', NotebookPaths::MAX_DEPTH + 1)],
		];
	}

	public function testParentAndContainment(): void {
		$this->assertSame('/Notes/Work', NotebookPaths::parent('/Notes/Work/Clients'));
		$this->assertSame('/Notes', NotebookPaths::parent('/Notes/Work'));
		$this->assertNull(NotebookPaths::parent('/Notes'));
		$this->assertTrue(NotebookPaths::isWithin('/Notes/Work/Clients', '/Notes/Work'));
		$this->assertTrue(NotebookPaths::isWithin('/Notes/Work', '/Notes/Work'));
		$this->assertFalse(NotebookPaths::isWithin('/Notes/Workshop', '/Notes/Work'));
	}

	public function testNamesCannotContainPathSeparators(): void {
		$this->assertSame('a b', NotebookPaths::sanitizeName(' a/b '));
		$this->assertSame('', NotebookPaths::sanitizeName('..'));
	}
}
