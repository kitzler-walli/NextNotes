<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Controller\AssetController;
use PHPUnit\Framework\TestCase;

class AssetUploadLimitTest extends TestCase {
	private const LIMIT = 2 * 1024 * 1024;

	public function testAFileAboveUploadMaxFilesizeIsTooLarge(): void {
		$upload = ['name' => 'video.mp4', 'tmp_name' => '', 'error' => UPLOAD_ERR_INI_SIZE];
		$this->assertTrue(AssetController::exceedsUploadLimit($upload, 7_000_000, self::LIMIT));
	}

	public function testABodyAbovePostMaxSizeIsTooLarge(): void {
		// PHP drops the whole body - there's no upload entry at all.
		$this->assertTrue(AssetController::exceedsUploadLimit(null, 9_000_000, self::LIMIT));
	}

	public function testAFileWithinTheLimitIsNot(): void {
		$upload = ['name' => 'note.pdf', 'tmp_name' => '/tmp/php123', 'error' => UPLOAD_ERR_OK];
		$this->assertFalse(AssetController::exceedsUploadLimit($upload, 600_000, self::LIMIT));
	}

	public function testAMissingFileInASmallRequestIsNot(): void {
		$this->assertFalse(AssetController::exceedsUploadLimit(null, 300, self::LIMIT));
	}

	public function testNoLimitAcceptsAnySize(): void {
		$this->assertFalse(AssetController::exceedsUploadLimit(null, 9_000_000_000, INF));
	}
}
