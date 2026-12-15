<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Service\MimeTypeRegistry;
use OCA\NextNotes\Service\NextNotesConfig;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

class MimeTypeRegistryTest extends TestCase {
	private string $path;

	protected function setUp(): void {
		$this->path = sys_get_temp_dir() . '/nextnotes-mimetypemapping-' . uniqid() . '.json';
	}

	protected function tearDown(): void {
		@unlink($this->path);
	}

	public function testRegistersIntoAMissingFile(): void {
		$registry = new MimeTypeRegistry($this->path);
		$this->assertFalse($registry->isRegistered());
		$this->assertTrue($registry->register());
		$this->assertTrue($registry->isRegistered());
		$this->assertSame(['nnote' => ['application/x-nextnotes', null]], json_decode(file_get_contents($this->path), true));
	}

	public function testKeepsOtherEntriesWhenRegisteringAndUnregistering(): void {
		file_put_contents($this->path, json_encode(['drawio' => ['application/x-drawio']]));
		$registry = new MimeTypeRegistry($this->path);

		$this->assertTrue($registry->register());
		$this->assertSame(['application/x-drawio'], json_decode(file_get_contents($this->path), true)['drawio']);

		$this->assertTrue($registry->unregister());
		$this->assertSame(['drawio' => ['application/x-drawio']], json_decode(file_get_contents($this->path), true));
	}

	public function testUnregisterLeavesAnEmptyObjectNotAList(): void {
		$registry = new MimeTypeRegistry($this->path);
		$registry->register();
		$registry->unregister();
		$this->assertSame('{}', trim(file_get_contents($this->path)));
	}

	public function testUnregisterLeavesSomeoneElsesNnoteMappingAlone(): void {
		file_put_contents($this->path, json_encode(['nnote' => ['text/plain']]));
		$registry = new MimeTypeRegistry($this->path);
		$this->assertTrue($registry->unregister());
		$this->assertSame(['nnote' => ['text/plain']], json_decode(file_get_contents($this->path), true));
	}

	public function testReportsAnUnwritableLocation(): void {
		$registry = new MimeTypeRegistry('/nonexistent-folder/mimetypemapping.json');
		$this->assertFalse($registry->register());
	}

	#[DataProvider('urls')]
	public function testCollabUrlValidation(string $url, bool $valid): void {
		$this->assertSame($valid, NextNotesConfig::isValidCollabWsUrl($url));
	}

	public static function urls(): array {
		return [
			['', true],
			['/notes-sync', true],
			['wss://sync.example.com/notes', true],
			['ws://localhost:1234', true],
			['//evil.example.com', false],
			['https://cloud.example.com/notes-sync', false],
			['notes-sync', false],
			['/notes sync', false],
			['wss://', false],
		];
	}
}
