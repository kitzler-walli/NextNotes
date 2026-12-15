<?php

declare(strict_types=1);

namespace OCA\NextNotes\Share;

use OCA\NextNotes\AppInfo\Application;
use OCA\NextNotes\Service\DocumentTextExtractor;
use OCA\NextNotes\Service\NoteFileService;
use OCP\AppFramework\Http\Template\PublicTemplateResponse;
use OCP\AppFramework\Http\TemplateResponse;
use OCP\AppFramework\Services\IInitialState;
use OCP\Files\File;
use OCP\IL10N;
use OCP\IURLGenerator;
use OCP\Share\IPublicShareTemplateProvider;
use OCP\Share\IShare;
use OCP\Util;

/**
 * Renders a read-only view of a shared note when visited via a public
 * link (no Nextcloud login) - reuses the exact content.json already
 * written by NoteFileService, so there's no separate format to keep in
 * sync. Scoped to read-only rendering deliberately: live collaborative
 * editing assumes an authenticated Nextcloud uid throughout (see
 * CollabTokenController, NextcloudAuth), and extending that to anonymous
 * share-token identities is a separate, larger piece of work.
 *
 * annotatedImage and fileAttachment nodes need rewriting before being
 * sent to the public page: their `src` points at AssetController's
 * authenticated OCS endpoint (401s with no session), and annotatedImage's
 * `shapesRef` is just an asset id the authenticated app resolves
 * client-side via its own session - neither works for an anonymous
 * visitor. See rewriteAssetReferences().
 */
class PublicShareTemplateProvider implements IPublicShareTemplateProvider {
	public function __construct(
		private NoteFileService $fileService,
		private DocumentTextExtractor $textExtractor,
		private IInitialState $initialState,
		private IL10N $l10n,
		private IURLGenerator $urlGenerator,
	) {
	}

	public function shouldRespond(IShare $share): bool {
		return $share->getNode()->getMimetype() === 'application/x-nextnotes';
	}

	public function renderPage(IShare $share, string $token, string $path): TemplateResponse {
		$node = $share->getNode();
		$contentJson = $node instanceof File ? $this->fileService->readContent($node) : ['type' => 'doc', 'content' => []];
		if ($node instanceof File) {
			$contentJson = $this->rewriteAssetReferences($contentJson, $token, $node);
		}
		// The physical filename is usually human-readable too (see
		// NoteFileService::renameToMatchTitle()), but deriving straight
		// from content here also covers a note that predates that fix and
		// hasn't been re-saved since.
		[$title] = $this->textExtractor->extract($contentJson);
		// The extractor's name for a note without text, in the visitor's language.
		if ($title === 'Untitled note') {
			$title = $this->l10n->t('Untitled note');
		}

		$this->initialState->provideInitialState('publicContentJson', $contentJson);

		Util::addScript(Application::APP_ID, 'nextnotes-public');

		$response = new PublicTemplateResponse(Application::APP_ID, 'public');
		$response->setHeaderTitle($title);
		$response->setHeaderDetails($this->l10n->t('Shared by %s', [$share->getShareOwner()]));
		$response->setParams(['pageTitle' => $title]);

		return $response;
	}

	/**
	 * Rewrites an annotatedImage node's `src` to PublicAssetController's
	 * token-scoped endpoint, and resolves `shapesRef` into an inline
	 * `shapes` array (rather than exposing a second endpoint the client
	 * would need to fetch separately) - see
	 * web/src/extensions/annotatedImage/PublicAnnotatedImageNode.ts, which
	 * declares `shapes` as a schema attribute specifically to receive
	 * this. A fileAttachment node's `src` is rewritten the same way as
	 * annotatedImage's, just under the `attachment` kind - it has no
	 * shapes-equivalent to resolve. Recurses into every node's `content`
	 * array since either node type can appear anywhere in the document,
	 * not just at the top level.
	 *
	 * @param array<string, mixed> $node
	 * @return array<string, mixed>
	 */
	private function rewriteAssetReferences(array $node, string $token, File $file): array {
		$type = $node['type'] ?? null;

		if (($type === 'annotatedImage' || $type === 'fileAttachment') && is_array($node['attrs'] ?? null)) {
			$attrs = $node['attrs'];
			$kind = $type === 'annotatedImage' ? 'asset' : 'attachment';

			if (is_string($attrs['src'] ?? null) && preg_match('#/assets/' . $kind . '/([^/?]+)$#', $attrs['src'], $matches)) {
				$attrs['src'] = $this->urlGenerator->linkToRoute('nextnotes.publicAsset.show', [
					'token' => $token,
					'kind' => $kind,
					'assetId' => $matches[1],
				]);
			}

			if ($type === 'annotatedImage') {
				$shapesRef = $attrs['shapesRef'] ?? null;
				$attrs['shapes'] = [];
				if (is_string($shapesRef) && $shapesRef !== '') {
					$shapesJson = $this->fileService->readBundleFile($file, 'shapes/' . basename($shapesRef));
					if ($shapesJson !== null) {
						$decoded = json_decode($shapesJson, true);
						if (is_array($decoded['shapes'] ?? null)) {
							$attrs['shapes'] = $decoded['shapes'];
						}
					}
				}
			}

			$node['attrs'] = $attrs;
		}

		if (is_array($node['content'] ?? null)) {
			$node['content'] = array_map(
				fn (mixed $child): mixed => is_array($child) ? $this->rewriteAssetReferences($child, $token, $file) : $child,
				$node['content'],
			);
		}

		return $node;
	}
}
