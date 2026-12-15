<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

/**
 * Builds the Tiptap/ProseMirror document for a note created from shared
 * content (the native apps' share extensions, POST /api/v1/notes/import):
 * shared text as paragraphs, a shared URL, then the uploaded files as
 * image or attachment nodes - the same node shapes the editor itself
 * creates (see shared/src/schema). The first line is the note's title, as
 * everywhere in NextNotes; if the share has no text, one is derived.
 */
class ImportDocumentBuilder {
	/**
	 * @param list<array{type: 'image', src: string, width: int, height: int}|array{type: 'attachment', src: string, filename: string, size: int}> $items
	 */
	public static function build(string $text, string $url, array $items): array {
		$lines = preg_split('/\R/u', trim($text)) ?: [];
		$lines = array_values(array_filter(array_map('trim', $lines), static fn (string $line): bool => $line !== ''));
		$url = trim($url);

		$content = [];
		if ($lines === []) {
			$content[] = self::paragraph(self::fallbackTitle($url, $items));
		}
		foreach ($lines as $line) {
			$content[] = self::paragraph($line);
		}
		// Share sheets often pass the URL as the text too - don't repeat it.
		if ($url !== '' && !in_array($url, $lines, true)) {
			$content[] = self::paragraph($url);
		}
		foreach ($items as $item) {
			if ($item['type'] === 'image') {
				$content[] = [
					'type' => 'annotatedImage',
					'attrs' => [
						'src' => $item['src'],
						'intrinsicWidth' => $item['width'],
						'intrinsicHeight' => $item['height'],
						'shapesRef' => null,
						'displayWidth' => null,
					],
				];
			} else {
				$content[] = [
					'type' => 'fileAttachment',
					'attrs' => ['src' => $item['src'], 'filename' => $item['filename'], 'size' => $item['size']],
				];
			}
		}
		// A trailing empty line to keep typing after the shared content.
		$content[] = ['type' => 'paragraph'];

		return ['type' => 'doc', 'content' => $content];
	}

	private static function fallbackTitle(string $url, array $items): string {
		if ($url !== '') {
			$host = parse_url($url, PHP_URL_HOST);
			return is_string($host) && $host !== '' ? preg_replace('/^www\./', '', $host) : $url;
		}
		foreach ($items as $item) {
			if ($item['type'] === 'attachment') {
				return pathinfo($item['filename'], PATHINFO_FILENAME) ?: 'Shared file';
			}
		}
		return count($items) > 1 ? 'Shared images' : 'Shared image';
	}

	private static function paragraph(string $text): array {
		return ['type' => 'paragraph', 'content' => [['type' => 'text', 'text' => $text]]];
	}
}
