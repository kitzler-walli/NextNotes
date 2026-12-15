<?php

declare(strict_types=1);

return [
	'routes' => [
		['name' => 'page#index', 'url' => '/', 'verb' => 'GET'],
		['name' => 'page#serviceWorker', 'url' => '/sw.js', 'verb' => 'GET'],
		// Administrators only (see AdminController) - the settings page.
		['name' => 'admin#saveUrl', 'url' => '/admin/collab-url', 'verb' => 'PUT'],
		['name' => 'admin#newSecret', 'url' => '/admin/secret', 'verb' => 'POST'],
		['name' => 'admin#registerFileType', 'url' => '/admin/file-type', 'verb' => 'POST'],
		// PublicPage + shared-secret guarded (see InternalBundleController) -
		// called only by the sync-server, never a browser.
		['name' => 'internalBundle#show', 'url' => '/internal/notes/{fileId}/bundle', 'verb' => 'GET', 'requirements' => ['fileId' => '\d+']],
		['name' => 'internalBundle#update', 'url' => '/internal/notes/{fileId}/bundle', 'verb' => 'PUT', 'requirements' => ['fileId' => '\d+']],
		['name' => 'internalBundle#permission', 'url' => '/internal/notes/{fileId}/permission', 'verb' => 'GET', 'requirements' => ['fileId' => '\d+']],
		// PublicPage, resolved by share token (see PublicAssetController) -
		// what an anonymous public-share visitor's <img src> actually hits.
		['name' => 'publicAsset#show', 'url' => '/public/{token}/assets/{kind}/{assetId}', 'verb' => 'GET', 'requirements' => ['kind' => 'asset|shapes|attachment']],
	],
	// OCSController routes (see NoteApiController) - reachable at
	// /ocs/v2.php/apps/nextnotes/api/v1/... with an OCS-APIRequest: true
	// header (or Bearer auth), which is what exempts them from the strict
	// per-request CSRF token a plain Controller route would otherwise need
	// regardless of auth method.
	'ocs' => [
		['name' => 'config#show', 'url' => '/api/v1/config', 'verb' => 'GET'],
		['name' => 'noteApi#index', 'url' => '/api/v1/notes', 'verb' => 'GET'],
		['name' => 'noteApi#create', 'url' => '/api/v1/notes', 'verb' => 'POST'],
		['name' => 'noteApi#import', 'url' => '/api/v1/notes/import', 'verb' => 'POST'],
		['name' => 'noteApi#sharedWithMe', 'url' => '/api/v1/notes/shared-with-me', 'verb' => 'GET'],
		['name' => 'noteApi#show', 'url' => '/api/v1/notes/{fileId}', 'verb' => 'GET', 'requirements' => ['fileId' => '\d+']],
		['name' => 'noteApi#delete', 'url' => '/api/v1/notes/{fileId}', 'verb' => 'DELETE', 'requirements' => ['fileId' => '\d+']],
		['name' => 'noteApi#state', 'url' => '/api/v1/notes/{fileId}/state', 'verb' => 'GET', 'requirements' => ['fileId' => '\d+']],
		['name' => 'noteApi#pin', 'url' => '/api/v1/notes/{fileId}/pin', 'verb' => 'PUT', 'requirements' => ['fileId' => '\d+']],
		['name' => 'noteApi#move', 'url' => '/api/v1/notes/{fileId}/move', 'verb' => 'PUT', 'requirements' => ['fileId' => '\d+']],
		['name' => 'noteApi#importContent', 'url' => '/api/v1/notes/{fileId}/imported-content', 'verb' => 'PUT', 'requirements' => ['fileId' => '\d+']],
		['name' => 'asset#create', 'url' => '/api/v1/notes/{fileId}/assets', 'verb' => 'POST', 'requirements' => ['fileId' => '\d+']],
		['name' => 'asset#show', 'url' => '/api/v1/notes/{fileId}/assets/{kind}/{assetId}', 'verb' => 'GET', 'requirements' => ['fileId' => '\d+', 'kind' => 'asset|shapes|attachment']],
		['name' => 'collabToken#create', 'url' => '/api/v1/notes/{fileId}/collab-token', 'verb' => 'POST', 'requirements' => ['fileId' => '\d+']],
		['name' => 'notebook#index', 'url' => '/api/v1/notebooks', 'verb' => 'GET'],
		['name' => 'notebook#create', 'url' => '/api/v1/notebooks', 'verb' => 'POST'],
		// Notebooks are addressed by path (notebooks nest) - see NotebookPaths.
		['name' => 'notebook#rename', 'url' => '/api/v1/notebooks/rename', 'verb' => 'PUT'],
		['name' => 'notebook#move', 'url' => '/api/v1/notebooks/move', 'verb' => 'PUT'],
		['name' => 'notebook#delete', 'url' => '/api/v1/notebooks', 'verb' => 'DELETE'],
	],
];
