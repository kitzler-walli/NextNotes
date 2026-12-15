import { App } from "./app/App";
import "./style.css";

/**
 * Entry for the native app shells (apps/apple, later Android): the same UI
 * as main.ts, loaded from the app bundle's native/index.html. The shell
 * injects window.NextNotesHost before this runs (see host.ts) and proxies
 * every relative request to the server, so there is no Nextcloud page -
 * and no service worker, since the app caches assets itself.
 */
document.documentElement.classList.add("nn-native");
const root = document.getElementById("nextnotes-app");
if (root) {
	new App(root);
}
