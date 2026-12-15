<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

/**
 * Derives a title/excerpt from a Tiptap/ProseMirror JSON document — used to
 * populate the derived index (NoteIndexService), never stored back into the
 * bundle itself.
 */
class DocumentTextExtractor {
	/** @return array{0: string, 1: string} [title, excerpt] */
	public function extract(array $doc): array {
		$text = trim($this->collectText($doc));
		$firstLine = trim(strtok($text, "\n") ?: '');
		$title = $firstLine !== '' ? mb_substr($firstLine, 0, 255) : 'Untitled note';
		$excerpt = mb_substr($text, 0, 200);
		return [$title, $excerpt];
	}

	private function collectText(mixed $node): string {
		if (!is_array($node)) {
			return '';
		}

		$out = '';
		if (($node['type'] ?? null) === 'text' && isset($node['text']) && is_string($node['text'])) {
			$out .= $node['text'];
		}

		foreach ($node['content'] ?? [] as $child) {
			$out .= $this->collectText($child);
		}

		if (in_array($node['type'] ?? null, ['paragraph', 'heading', 'codeBlock'], true)) {
			$out .= "\n";
		}

		return $out;
	}
}
