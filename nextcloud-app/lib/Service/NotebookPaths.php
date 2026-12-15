<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

/**
 * Notebook paths: "/Notes" (the default notebook) or any folder below it,
 * e.g. "/Notes/Work/Clients" - notebooks nest like folders. Every endpoint
 * that accepts a notebook path validates it here, so nothing can reach
 * outside the user's Notes folder.
 */
class NotebookPaths {
	public const ROOT = '/Notes';
	/** Deep enough for any real use; stops runaway recursion on odd trees. */
	public const MAX_DEPTH = 12;

	/** The normalized path, or null when it isn't a notebook path. */
	public static function normalize(string $path): ?string {
		$path = rtrim(trim($path), '/');
		if ($path !== self::ROOT && !str_starts_with($path, self::ROOT . '/')) {
			return null;
		}
		$segments = explode('/', substr($path, strlen(self::ROOT) + 1));
		if ($path === self::ROOT) {
			return $path;
		}
		if (count($segments) > self::MAX_DEPTH) {
			return null;
		}
		foreach ($segments as $segment) {
			if ($segment === '' || $segment === '.' || $segment === '..' || preg_match('/[\\\\\x00-\x1F]/', $segment)) {
				return null;
			}
		}
		return $path;
	}

	public static function parent(string $path): ?string {
		if ($path === self::ROOT) {
			return null;
		}
		return substr($path, 0, (int)strrpos($path, '/'));
	}

	/** True if $candidate is $path itself or somewhere inside it. */
	public static function isWithin(string $candidate, string $path): bool {
		return $candidate === $path || str_starts_with($candidate, $path . '/');
	}

	/** Folder names: no slashes or control characters, trimmed, max 100 chars. */
	public static function sanitizeName(string $name): string {
		$clean = preg_replace('/[\\\\\/:*?"<>|\x00-\x1F]/', ' ', $name) ?? $name;
		$clean = trim(preg_replace('/\s+/', ' ', $clean) ?? $clean);
		$clean = mb_substr($clean, 0, 100);
		return $clean === '.' || $clean === '..' ? '' : $clean;
	}
}
