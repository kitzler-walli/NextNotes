<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Service\DocumentTextExtractor;
use PHPUnit\Framework\TestCase;

class DocumentTextExtractorTest extends TestCase {
	private DocumentTextExtractor $extractor;

	protected function setUp(): void {
		$this->extractor = new DocumentTextExtractor();
	}

	public function testEmptyDocumentGetsUntitledFallback(): void {
		[$title, $excerpt] = $this->extractor->extract(['type' => 'doc', 'content' => []]);

		$this->assertSame('Untitled note', $title);
		$this->assertSame('', $excerpt);
	}

	public function testFirstLineBecomesTitleAndFullTextBecomesExcerpt(): void {
		$doc = $this->paragraphDoc(['My Note Title', 'Some more body text.']);

		[$title, $excerpt] = $this->extractor->extract($doc);

		$this->assertSame('My Note Title', $title);
		$this->assertSame("My Note Title\nSome more body text.", $excerpt);
	}

	public function testHeadingNodesAlsoContributeANewline(): void {
		$doc = [
			'type' => 'doc',
			'content' => [
				['type' => 'heading', 'content' => [['type' => 'text', 'text' => 'A Heading']]],
				['type' => 'paragraph', 'content' => [['type' => 'text', 'text' => 'Body']]],
			],
		];

		[$title] = $this->extractor->extract($doc);

		$this->assertSame('A Heading', $title);
	}

	public function testNonTextLeafNodesAreIgnoredWithoutCrashing(): void {
		// e.g. an annotatedImage node has no 'text' field of its own - just
		// attrs - and shouldn't blow up collectText()'s is_string() check.
		$doc = [
			'type' => 'doc',
			'content' => [
				['type' => 'annotatedImage', 'attrs' => ['src' => 'irrelevant']],
				['type' => 'paragraph', 'content' => [['type' => 'text', 'text' => 'After the image']]],
			],
		];

		[$title] = $this->extractor->extract($doc);

		$this->assertSame('After the image', $title);
	}

	public function testTitleIsTruncatedTo255Characters(): void {
		$longLine = str_repeat('a', 300);
		$doc = $this->paragraphDoc([$longLine]);

		[$title] = $this->extractor->extract($doc);

		$this->assertSame(255, mb_strlen($title));
		$this->assertSame(str_repeat('a', 255), $title);
	}

	public function testExcerptIsTruncatedTo200Characters(): void {
		$doc = $this->paragraphDoc([str_repeat('b', 300)]);

		[, $excerpt] = $this->extractor->extract($doc);

		$this->assertSame(200, mb_strlen($excerpt));
	}

	public function testLeadingAndTrailingWhitespaceIsTrimmed(): void {
		$doc = $this->paragraphDoc(['  Padded title  ']);

		[$title, $excerpt] = $this->extractor->extract($doc);

		$this->assertSame('Padded title', $title);
		$this->assertSame('Padded title', $excerpt);
	}

	/** @param string[] $paragraphs */
	private function paragraphDoc(array $paragraphs): array {
		return [
			'type' => 'doc',
			'content' => array_map(
				static fn (string $text): array => ['type' => 'paragraph', 'content' => [['type' => 'text', 'text' => $text]]],
				$paragraphs,
			),
		];
	}
}
