<?php

declare(strict_types=1);

namespace OCA\NextNotes\Preview;

use OCA\NextNotes\Service\DocumentTextExtractor;
use OCA\NextNotes\Service\NoteFileService;
use OCA\NextNotes\Service\ServerPaths;
use OCP\Files\File;
use OCP\Files\FileInfo;
use OCP\IImage;
use OCP\Image;
use OCP\Preview\IProviderV2;
use Throwable;

/**
 * Thumbnail = the note's derived title/excerpt (same text NoteIndexService
 * caches) rendered onto an image, same approach as core's TXT provider.
 */
class NNoteProvider implements IProviderV2 {
	public function __construct(
		private NoteFileService $fileService,
		private DocumentTextExtractor $textExtractor,
	) {
	}

	public function getMimeType(): string {
		return '/application\/x-nextnotes/';
	}

	public function isAvailable(FileInfo $file): bool {
		return $file->getSize() > 0;
	}

	public function getThumbnail(File $file, int $maxX, int $maxY): ?IImage {
		try {
			$content = $this->fileService->readContent($file);
		} catch (Throwable) {
			return null;
		}

		// excerpt already starts with the title line (see
		// DocumentTextExtractor), so it alone is the full preview text.
		[, $excerpt] = $this->textExtractor->extract($content);
		$text = trim($excerpt);
		if ($text === '') {
			return null;
		}

		$lines = preg_split("/\r\n|\n|\r/", $text) ?: [];

		$fontSize = $maxX ? (int)((1 / 32) * $maxX) : 5;
		$lineSize = (int)ceil($fontSize * 1.5);

		$image = imagecreate($maxX, $maxY);
		imagecolorallocate($image, 255, 255, 255);
		$textColor = imagecolorallocate($image, 0, 0, 0);

		$fontFile = ServerPaths::serverRoot() . '/core/fonts/NotoSans-Regular.ttf';
		$canUseTTF = function_exists('imagettftext') && is_file($fontFile);

		foreach ($lines as $index => $line) {
			$index++;
			$x = 4;
			$y = (int)($index * $lineSize);

			if ($canUseTTF) {
				imagettftext($image, $fontSize, 0, $x, $y, $textColor, $fontFile, $line);
			} else {
				imagestring($image, 2, $x, $y - $fontSize, $line, $textColor);
			}

			if (($index * $lineSize) >= $maxY) {
				break;
			}
		}

		$imageObject = new Image();
		$imageObject->setResource($image);

		return $imageObject->valid() ? $imageObject : null;
	}
}
