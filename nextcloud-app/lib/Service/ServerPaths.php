<?php

declare(strict_types=1);

namespace OCA\NextNotes\Service;

use OCP\Util;
use ReflectionClass;

/**
 * The two server locations NextNotes needs and Nextcloud's public API
 * has no getter for - derived without touching private classes.
 */
class ServerPaths {
	/**
	 * Nextcloud's installation folder, from where its own public API
	 * lives: <root>/lib/public/Util.php.
	 */
	public static function serverRoot(): string {
		return dirname((string)(new ReflectionClass(Util::class))->getFileName(), 3);
	}

	/**
	 * Where config.php and the admin's mimetype overrides live - the same
	 * rule Nextcloud applies: NEXTCLOUD_CONFIG_DIR, else <root>/config.
	 * Ends with a slash.
	 */
	public static function configDir(): string {
		$fromEnv = getenv('NEXTCLOUD_CONFIG_DIR');
		if (is_string($fromEnv) && $fromEnv !== '') {
			return rtrim($fromEnv, '/') . '/';
		}
		return self::serverRoot() . '/config/';
	}
}
