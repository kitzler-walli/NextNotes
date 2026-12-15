<?php

declare(strict_types=1);

require_once __DIR__ . '/../vendor/autoload.php';

/**
 * These are deliberately *unit* tests, not Nextcloud's own integration
 * test harness (`Test\TestCase`) - they don't boot a full server (DB
 * connection, config, session, …), so `lib/base.php` is never required.
 * The classes under test still type-hint real `OCP\...` interfaces
 * (e.g. NoteFileService's `OCP\Files\File` param), so PHPUnit's
 * createMock() needs those interface definitions loadable - this
 * container already ships the real Nextcloud server those files belong
 * to (see docker-compose.yml's nextcloud service), so autoloading
 * straight from it is simpler and more accurate than vendoring a stub
 * copy of Nextcloud's public API that could drift from the real thing.
 *
 * Only resolves classes actually referenced by what's under test right
 * now - extend the search paths below if a future test needs more of
 * Nextcloud's own class tree.
 */
spl_autoload_register(static function (string $class): void {
	$prefixes = [
		'OCP\\' => '/var/www/html/lib/public/',
		'OC\\' => '/var/www/html/lib/private/',
	];
	foreach ($prefixes as $prefix => $baseDir) {
		if (!str_starts_with($class, $prefix)) {
			continue;
		}
		$relative = substr($class, strlen($prefix));
		$path = $baseDir . str_replace('\\', '/', $relative) . '.php';
		if (is_file($path)) {
			require_once $path;
		}
		return;
	}
});
