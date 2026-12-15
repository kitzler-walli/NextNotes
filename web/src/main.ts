import { App } from "./app/App";
import { registerServiceWorker } from "./pwa";
import { showSetupNoticeIfNeeded } from "./setupNotice";
import "./style.css";

const root = document.getElementById("nextnotes-app");
if (root && !showSetupNoticeIfNeeded(root)) {
	new App(root);
	registerServiceWorker();
}
