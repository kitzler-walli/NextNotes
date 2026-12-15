<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

/**
 * Maps .nnote to application/x-nextnotes in config/mimetypemapping.json -
 * the override file Nextcloud documents for custom file types, and the
 * only way to add one (there is no registration API for apps as of
 * Nextcloud 35; see https://github.com/nextcloud/server/issues/10131).
 * Merges into the file, so an admin's own entries and other apps' stay.
 */
class MimeTypeRegistry {
	public const EXTENSION = 'nnote';
	public const MIME_TYPE = 'application/x-nextnotes';

	private string $path;

	public function __construct(?string $path = null) {
		$this->path = $path ?? ServerPaths::configDir() . 'mimetypemapping.json';
	}

	public function path(): string {
		return $this->path;
	}

	public function isRegistered(): bool {
		return ($this->read()[self::EXTENSION][0] ?? null) === self::MIME_TYPE;
	}

	/**
	 * @return bool false when the file can't be written (a read-only
	 *              config folder) - the admin then adds the entry by hand,
	 *              see Settings\AdminSettings.
	 */
	public function register(): bool {
		if ($this->isRegistered()) {
			return true;
		}
		$mapping = $this->read();
		$mapping[self::EXTENSION] = [self::MIME_TYPE, null];
		return $this->write($mapping);
	}

	/** Removes only NextNotes' own entry; a different mapping for .nnote stays. */
	public function unregister(): bool {
		if (!$this->isRegistered()) {
			return true;
		}
		$mapping = $this->read();
		unset($mapping[self::EXTENSION]);
		return $this->write($mapping);
	}

	/** @return array<string, mixed> */
	private function read(): array {
		if (!is_file($this->path)) {
			return [];
		}
		$decoded = json_decode((string)@file_get_contents($this->path), true);
		return is_array($decoded) ? $decoded : [];
	}

	/** @param array<string, mixed> $mapping */
	private function write(array $mapping): bool {
		// An empty PHP array would become "[]"; the file is an object.
		$json = json_encode($mapping === [] ? new \stdClass() : $mapping, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES);
		return $json !== false && @file_put_contents($this->path, $json . "\n") !== false;
	}
}
