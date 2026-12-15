import { h } from "./dom";

let container: HTMLElement | null = null;

/** Minimal toast in the style of @nextcloud/dialogs' showError/showSuccess -
 * failures used to be swallowed silently (a rejected fetch just logged to
 * the console), leaving the user guessing whether an action happened. */
export function showToast(message: string, kind: "info" | "error" = "info"): void {
	if (!container || !container.isConnected) {
		container = h("div", { class: "nn-toasts", role: "status", "aria-live": "polite" });
		document.body.appendChild(container);
	}
	const toast = h("div", { class: `nn-toast nn-toast--${kind}`, text: message });
	container.appendChild(toast);
	setTimeout(() => toast.classList.add("nn-toast--leaving"), 4000);
	setTimeout(() => toast.remove(), 4400);
}
