<?php

declare(strict_types=1);

namespace OCA\NextNotes\Tests\Unit;

use OCA\NextNotes\Controller\ConfigController;
use OCA\NextNotes\Controller\NoteApiController;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * The pure helpers behind the client-app endpoints (GET /config, and
 * POST /notes with an initial document written offline).
 */
class ClientApiTest extends TestCase {
	public function testRelativeWsPathResolvesAgainstServerUrl(): void {
		$this->assertSame('wss://cloud.example.com/hocuspocus', ConfigController::absoluteWsUrl('/hocuspocus', 'https://cloud.example.com/'));
		$this->assertSame('ws://localhost:8180/hocuspocus', ConfigController::absoluteWsUrl('/hocuspocus', 'http://localhost:8180/'));
	}

	public function testAbsoluteWsUrlIsKeptAsIs(): void {
		$this->assertSame('wss://sync.example.com', ConfigController::absoluteWsUrl('wss://sync.example.com', 'https://cloud.example.com/'));
		$this->assertSame('', ConfigController::absoluteWsUrl('', 'https://cloud.example.com/'));
	}

	public function testValidInitialDocumentIsAccepted(): void {
		$doc = ['type' => 'doc', 'content' => [['type' => 'paragraph']]];
		$parsed = NoteApiController::parseInitialDocument(json_encode($doc), base64_encode("\x01\x02yjs"));
		$this->assertNotNull($parsed);
		$this->assertSame($doc, $parsed[0]);
		$this->assertSame("\x01\x02yjs", $parsed[1]);
	}

	#[DataProvider('invalidInitialDocuments')]
	public function testInvalidInitialDocumentIsRejected(?string $contentJson, ?string $crdtBase64): void {
		$this->assertNull(NoteApiController::parseInitialDocument($contentJson, $crdtBase64));
	}

	public static function invalidInitialDocuments(): array {
		$doc = json_encode(['type' => 'doc', 'content' => []]);
		return [
			'content without crdt' => [$doc, null],
			'crdt without content' => [null, base64_encode('x')],
			'content not json' => ['{nope', base64_encode('x')],
			'content not a doc' => [json_encode(['type' => 'paragraph']), base64_encode('x')],
			'crdt not base64' => [$doc, '***'],
			'crdt empty' => [$doc, ''],
		];
	}
}
