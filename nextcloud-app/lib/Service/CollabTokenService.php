<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

use RuntimeException;

/**
 * Issues short-lived HMAC-signed tokens that let the sync-server (Node,
 * running Hocuspocus) verify a websocket connection without either service
 * needing to share a database or call back into the other synchronously
 * for every message - see NextcloudAuth in sync-server for the verify side.
 *
 * Token shape: "<base64url(json payload)>.<hex hmac-sha256 signature>".
 * Both sides derive the signature from the same NEXTNOTES_SHARED_SECRET
 * environment variable (set identically for both containers in
 * docker-compose.yml).
 */
class CollabTokenService {
	public function __construct(
		private NextNotesConfig $config,
	) {
	}

	/** @throws RuntimeException when no shared secret is set yet */
	public function issueToken(string $userId, int $fileId, string $permission, int $ttlSeconds = 60): string {
		$secret = $this->config->sharedSecret();
		if ($secret === '') {
			throw new RuntimeException('NextNotes shared secret is not configured (Administration settings -> NextNotes)');
		}
		$payload = [
			'uid' => $userId,
			'fileId' => $fileId,
			'perm' => $permission,
			'iat' => time(),
			'exp' => time() + $ttlSeconds,
		];

		$payloadB64 = $this->base64UrlEncode(json_encode($payload, JSON_THROW_ON_ERROR));
		$signature = hash_hmac('sha256', $payloadB64, $secret);

		return "$payloadB64.$signature";
	}

	private function base64UrlEncode(string $data): string {
		return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
	}
}
