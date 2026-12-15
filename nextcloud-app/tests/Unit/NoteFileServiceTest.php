<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Service\NoteFileService;
use OCP\Files\File;
use OCP\Files\Folder;
use OCP\Lock\ILockingProvider;
use OCP\Lock\LockedException;
use RuntimeException;
use PHPUnit\Framework\TestCase;
use ZipArchive;

class NoteFileServiceTest extends TestCase {
	private NoteFileService $service;

	protected function setUp(): void {
		$this->service = new NoteFileService();
	}

	/**
	 * A File double backed by an in-memory byte string, standing in for
	 * the real storage-backed getContent()/putContent() round trip -
	 * NoteFileService only ever reads/writes a file's bytes wholesale (see
	 * its own docblock on why: ZipArchive needs a local path), so this is
	 * a faithful stand-in without needing a real Nextcloud storage backend.
	 */
	private function fileWithBytes(string $bytes): File {
		$storage = ['bytes' => $bytes];
		$file = $this->createMock(File::class);
		// A plain `use (&$storage)` closure, not `static fn () =>` - an
		// arrow function auto-captures by value (a frozen snapshot at
		// creation time), so it would never observe putContent()'s later
		// mutations to the very same $storage array below.
		$file->method('getContent')->willReturnCallback(static function () use (&$storage) {
			return $storage['bytes'];
		});
		$file->method('putContent')->willReturnCallback(static function ($data) use (&$storage): void {
			$storage['bytes'] = $data;
		});
		return $file;
	}

	/**
	 * A valid zip archive with none of NoteFileService's own entries yet -
	 * standing in for a bundle before its first content/meta/asset write.
	 * Needs at least one entry: libzip silently deletes the underlying
	 * file on close() instead of writing it when an archive has zero
	 * entries, which isn't a state a real .nnote file is ever actually in
	 * anyway (createNote() always writes content.json + meta.json up
	 * front).
	 */
	private function emptyZipBytes(): string {
		$tmpPath = tempnam(sys_get_temp_dir(), 'nnote-test');
		$zip = new ZipArchive();
		$zip->open($tmpPath, ZipArchive::CREATE | ZipArchive::OVERWRITE);
		$zip->addFromString('.nnote-placeholder', '');
		$zip->close();
		$bytes = file_get_contents($tmpPath);
		unlink($tmpPath);
		return $bytes;
	}

	public function testReadContentReturnsEmptyDocumentWhenNeverWritten(): void {
		$file = $this->fileWithBytes($this->emptyZipBytes());

		$content = $this->service->readContent($file);

		$this->assertSame(['type' => 'doc', 'content' => [['type' => 'paragraph']]], $content);
	}

	public function testWriteContentThenReadContentRoundTrips(): void {
		$file = $this->fileWithBytes($this->emptyZipBytes());
		$doc = ['type' => 'doc', 'content' => [['type' => 'paragraph', 'content' => [['type' => 'text', 'text' => 'hi']]]]];

		$this->service->writeContent($file, $doc);

		$this->assertSame($doc, $this->service->readContent($file));
	}

	public function testWriteMetaThenReadMetaRoundTrips(): void {
		$file = $this->fileWithBytes($this->emptyZipBytes());
		$meta = ['title' => 'My Note', 'pinned' => true, 'color' => '#ffcc00'];

		$this->service->writeMeta($file, $meta);

		$this->assertSame($meta, $this->service->readMeta($file));
	}

	public function testReadMetaReturnsEmptyArrayWhenNeverWritten(): void {
		$file = $this->fileWithBytes($this->emptyZipBytes());

		$this->assertSame([], $this->service->readMeta($file));
	}

	public function testBundleFileRoundTripsAndExistsReflectsState(): void {
		$file = $this->fileWithBytes($this->emptyZipBytes());

		$this->assertFalse($this->service->bundleFileExists($file, 'assets/pic.png'));
		$this->assertNull($this->service->readBundleFile($file, 'assets/pic.png'));

		$this->service->writeBundleFile($file, 'assets/pic.png', 'raw-bytes-here');

		$this->assertTrue($this->service->bundleFileExists($file, 'assets/pic.png'));
		$this->assertSame('raw-bytes-here', $this->service->readBundleFile($file, 'assets/pic.png'));
	}

	public function testWritingContentDoesNotClobberAnUnrelatedBundleFile(): void {
		// writeCheckpoint()/writeEntries() re-zip every call from a fresh
		// download - this guards against a naive implementation that
		// rebuilds the zip from only the entries it was explicitly given,
		// silently dropping everything else already in the bundle (an
		// already-uploaded image, in this case).
		$file = $this->fileWithBytes($this->emptyZipBytes());
		$this->service->writeBundleFile($file, 'assets/pic.png', 'image-bytes');

		$this->service->writeContent($file, ['type' => 'doc', 'content' => []]);

		$this->assertSame('image-bytes', $this->service->readBundleFile($file, 'assets/pic.png'));
	}

	public function testWriteEntriesRetriesOnLockedExceptionAndEventuallySucceeds(): void {
		$storage = ['bytes' => $this->emptyZipBytes()];
		$putContentCalls = 0;
		$file = $this->createMock(File::class);
		$file->method('getContent')->willReturnCallback(static function () use (&$storage) {
			return $storage['bytes'];
		});
		$file->method('putContent')->willReturnCallback(static function ($data) use (&$storage, &$putContentCalls): void {
			$putContentCalls++;
			if ($putContentCalls < 3) {
				throw new LockedException('locked');
			}
			$storage['bytes'] = $data;
		});

		$this->service->writeContent($file, ['type' => 'doc', 'content' => []]);

		$this->assertSame(3, $putContentCalls);
		$this->assertSame(['type' => 'doc', 'content' => []], $this->service->readContent($file));
	}

	public function testWriteEntriesGivesUpAfterFiveLockedExceptions(): void {
		$putContentCalls = 0;
		$file = $this->createMock(File::class);
		$file->method('getContent')->willReturn($this->emptyZipBytes());
		$file->method('putContent')->willReturnCallback(static function () use (&$putContentCalls): void {
			$putContentCalls++;
			throw new LockedException('locked');
		});

		$this->expectException(LockedException::class);
		try {
			$this->service->writeContent($file, ['type' => 'doc', 'content' => []]);
		} finally {
			$this->assertSame(5, $putContentCalls);
		}
	}

	public function testWritesHoldAPerBundleAppLockAndReleaseItEvenOnFailure(): void {
		$calls = [];
		$locking = $this->createMock(ILockingProvider::class);
		$locking->method('acquireLock')->willReturnCallback(static function (string $path, int $type) use (&$calls): void {
			$calls[] = ['acquire', $path, $type];
		});
		$locking->method('releaseLock')->willReturnCallback(static function (string $path, int $type) use (&$calls): void {
			$calls[] = ['release', $path, $type];
		});
		$service = new NoteFileService($locking);

		$file = $this->createMock(File::class);
		$file->method('getId')->willReturn(42);
		$file->method('getContent')->willReturn($this->emptyZipBytes());
		$file->method('putContent')->willThrowException(new RuntimeException('disk full'));

		try {
			$service->writeContent($file, ['type' => 'doc', 'content' => []]);
			$this->fail('expected the write to fail');
		} catch (RuntimeException) {
		}

		$this->assertSame([
			['acquire', 'nextnotes/bundle/42', ILockingProvider::LOCK_EXCLUSIVE],
			['release', 'nextnotes/bundle/42', ILockingProvider::LOCK_EXCLUSIVE],
		], $calls);
	}

	public function testAWriteWaitsForAnotherWriteToTheSameBundle(): void {
		$attempts = 0;
		$locking = $this->createMock(ILockingProvider::class);
		$locking->method('acquireLock')->willReturnCallback(static function () use (&$attempts): void {
			$attempts++;
			if ($attempts < 3) {
				throw new LockedException('nextnotes/bundle/7');
			}
		});
		$service = new NoteFileService($locking);

		$storage = ['bytes' => $this->emptyZipBytes()];
		$file = $this->createMock(File::class);
		$file->method('getId')->willReturn(7);
		$file->method('getContent')->willReturnCallback(static function () use (&$storage) {
			return $storage['bytes'];
		});
		$file->method('putContent')->willReturnCallback(static function ($data) use (&$storage): void {
			$storage['bytes'] = $data;
		});

		$service->writeBundleFile($file, 'shapes/a.json', '{}');

		$this->assertSame(3, $attempts);
		$this->assertSame('{}', $service->readBundleFile($file, 'shapes/a.json'));
	}

	public function testRenameToMatchTitleIsANoOpWhenNameAlreadyMatches(): void {
		$file = $this->createMock(File::class);
		$file->method('getName')->willReturn('My Title.nnote');
		$file->expects($this->never())->method('move');

		$result = $this->service->renameToMatchTitle($file, 'My Title');

		$this->assertSame($file, $result);
	}

	public function testRenameToMatchTitleRenamesAndSanitizesTheTitle(): void {
		$file = $this->createMock(File::class);
		$file->method('getName')->willReturn('random123.nnote');
		$parent = $this->createMock(Folder::class);
		$parent->method('getPath')->willReturn('/admin/files/Notes');
		$parent->method('nodeExists')->willReturn(false);
		$file->method('getParent')->willReturn($parent);
		// A title containing a path separator must not leak it into the
		// filename - sanitizeFilename() replaces it with a space.
		$file->expects($this->once())->method('move')->with('/admin/files/Notes/Report Q1 Q2.nnote');

		$this->service->renameToMatchTitle($file, 'Report Q1/Q2');
	}

	public function testRenameToMatchTitleAppendsANumericSuffixOnCollision(): void {
		$file = $this->createMock(File::class);
		$file->method('getName')->willReturn('random123.nnote');
		$parent = $this->createMock(Folder::class);
		$parent->method('getPath')->willReturn('/admin/files/Notes');
		$parent->method('nodeExists')->willReturnMap([
			['Duplicate.nnote', true],
			['Duplicate (2).nnote', true],
			['Duplicate (3).nnote', false],
		]);
		$file->method('getParent')->willReturn($parent);
		$file->expects($this->once())->method('move')->with('/admin/files/Notes/Duplicate (3).nnote');

		$this->service->renameToMatchTitle($file, 'Duplicate');
	}

	public function testAttachmentDownloadsUseTheOriginalName(): void {
		$this->assertSame(
			'attachment; filename="Report.pdf"; filename*=UTF-8\'\'Report.pdf',
			NoteFileService::downloadContentDisposition('attachment', '8a5f8fbf-Report.pdf'),
		);
	}

	public function testAttachmentDownloadNamesKeepNonAsciiInTheUtf8Form(): void {
		$this->assertSame(
			'attachment; filename="Pr__sentation 2026.pptx"; filename*=UTF-8\'\'Pr%C3%A4sentation%202026.pptx',
			NoteFileService::downloadContentDisposition('attachment', '0badc0de-Präsentation 2026.pptx'),
		);
	}

	public function testOtherAssetsKeepTheirStoredName(): void {
		$this->assertSame(
			'attachment; filename="0123456789abcdef.png"; filename*=UTF-8\'\'0123456789abcdef.png',
			NoteFileService::downloadContentDisposition('asset', '0123456789abcdef.png'),
		);
	}

	public function testRenameToMatchTitleRetriesWhileTheFileIsBrieflyLocked(): void {
		$file = $this->createMock(File::class);
		$file->method('getName')->willReturn('random123.nnote');
		$parent = $this->createMock(Folder::class);
		$parent->method('getPath')->willReturn('/admin/files/Notes');
		$parent->method('nodeExists')->willReturn(false);
		$file->method('getParent')->willReturn($parent);
		$moves = 0;
		$file->method('move')->willReturnCallback(static function () use (&$moves, $file) {
			$moves++;
			if ($moves < 3) {
				throw new LockedException('locked');
			}
			return $file;
		});

		$this->assertSame($file, $this->service->renameToMatchTitle($file, 'Euro Datenbank'));
		$this->assertSame(3, $moves);
	}

	public function testRenameToMatchTitleKeepsTheNameWhenTheFileStaysLocked(): void {
		$file = $this->createMock(File::class);
		$file->method('getName')->willReturn('random123.nnote');
		$parent = $this->createMock(Folder::class);
		$parent->method('getPath')->willReturn('/admin/files/Notes');
		$parent->method('nodeExists')->willReturn(false);
		$file->method('getParent')->willReturn($parent);
		$file->expects($this->exactly(5))->method('move')->willThrowException(new LockedException('locked'));

		// No exception: the note is created, just not renamed yet.
		$this->assertSame($file, $this->service->renameToMatchTitle($file, 'Euro Datenbank'));
	}
}
