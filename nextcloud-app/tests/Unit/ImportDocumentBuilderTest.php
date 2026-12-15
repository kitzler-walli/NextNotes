<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Service\ImportDocumentBuilder;
use PHPUnit\Framework\TestCase;

class ImportDocumentBuilderTest extends TestCase {
	private static function texts(array $doc): array {
		return array_map(static fn (array $node): ?string => $node['content'][0]['text'] ?? $node['type'], $doc['content']);
	}

	public function testTextBecomesParagraphsWithTheFirstLineAsTitle(): void {
		$doc = ImportDocumentBuilder::build("Recipe idea\n\nUse more garlic", '', []);
		$this->assertSame(['Recipe idea', 'Use more garlic', 'paragraph'], self::texts($doc));
	}

	public function testUrlIsAddedOnceAndTitledByHostWithoutText(): void {
		$this->assertSame(['example.com', 'https://www.example.com/a', 'paragraph'], self::texts(ImportDocumentBuilder::build('', 'https://www.example.com/a', [])));
		// Share sheets often pass the URL as the text as well.
		$this->assertSame(['https://example.com/a', 'paragraph'], self::texts(ImportDocumentBuilder::build('https://example.com/a', 'https://example.com/a', [])));
	}

	public function testFilesBecomeImageAndAttachmentNodes(): void {
		$doc = ImportDocumentBuilder::build('', '', [
			['type' => 'image', 'src' => '/ocs/a.png', 'width' => 800, 'height' => 600],
			['type' => 'attachment', 'src' => '/ocs/b.pdf', 'filename' => 'Invoice March.pdf', 'size' => 1234],
		]);
		$this->assertSame('Invoice March', $doc['content'][0]['content'][0]['text']);
		$this->assertSame(['src' => '/ocs/a.png', 'intrinsicWidth' => 800, 'intrinsicHeight' => 600, 'shapesRef' => null, 'displayWidth' => null], $doc['content'][1]['attrs']);
		$this->assertSame('fileAttachment', $doc['content'][2]['type']);
		$this->assertSame('Shared image', ImportDocumentBuilder::build('', '', [['type' => 'image', 'src' => '/x', 'width' => 1, 'height' => 1]])['content'][0]['content'][0]['text']);
	}
}
