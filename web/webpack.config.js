const path = require('node:path')
const webpackConfig = require('@nextcloud/webpack-vue-config')

// Three entries, deliberately kept separate:
// - main: the portable, framework-light editor + note list UI. Mounts into
//   our standalone app page (PageController) and, later, the macOS/iOS
//   WebView shells - it must stay free of Nextcloud-page-specific globals.
// - viewer: Files-app integration glue (registers with @nextcloud/viewer).
//   Nextcloud-page-specific by nature, loaded only via Util::addInitScript
//   on pages that can open a Viewer, never inside the WebView shells.
// - public: read-only render for an anonymous public-share visitor (see
//   PublicShareTemplateProvider.php) - no collab/auth of any kind.
webpackConfig.entry = {
	main: path.join(__dirname, 'src', 'main.ts'),
	viewer: path.join(__dirname, 'src', 'viewer-integration.ts'),
	public: path.join(__dirname, 'src', 'public-view.ts'),
	// Service worker (offline app shell + note assets, installable PWA) -
	// served by PageController::serviceWorker() at /apps/nextnotes/sw.js
	// so its scope is the whole app.
	sw: path.join(__dirname, 'src', 'sw.ts'),
	// The UI for the native app shells (apps/apple), copied into the app
	// bundle together with native/index.html by `pnpm build:native`.
	native: path.join(__dirname, 'src', 'native.ts'),
	// Administration settings -> NextNotes (Settings\AdminSettings).
	admin: path.join(__dirname, 'src', 'admin.ts'),
}

// Land the build directly in the Nextcloud app's js/ folder, keeping /web
// as its own workspace package so its editor core stays reusable.
webpackConfig.output.path = path.resolve(__dirname, '../nextcloud-app/js')
webpackConfig.output.publicPath = '/apps/nextnotes/js/'

// Only one yjs is ever installed (pnpm dedupes it workspace-wide), but
// webpack can still resolve it through two different paths - once via
// this package's own node_modules, once via the @nextnotes/shared
// workspace symlink - and treat them as separate module instances. Yjs
// itself warns loudly about exactly this ("constructor checks failing")
// since it breaks `instanceof` checks between the two copies. Aliasing
// forces every importer to the single real copy on disk.
webpackConfig.resolve = webpackConfig.resolve || {}
webpackConfig.resolve.alias = {
	...webpackConfig.resolve.alias,
	yjs: path.resolve(__dirname, 'node_modules/yjs'),
}

module.exports = webpackConfig
