import { h } from "./dom";
import { t } from "../i18n";

interface ConfirmOptions {
	title: string;
	message: string;
	confirmLabel: string;
	danger?: boolean;
}

/** An in-app modal in Nextcloud's NcDialog style, replacing window.confirm()
 * (which renders as an unstyled, page-blocking browser chrome box and is
 * suppressed entirely inside some WebView shells). Resolves true on confirm. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
	return new Promise((resolve) => {
		const previouslyFocused = document.activeElement as HTMLElement | null;
		const cancel = h("button", { type: "button", class: "nn-button", text: t("Cancel") });
		const confirm = h("button", { type: "button", class: `nn-button ${options.danger ? "nn-button--error" : "nn-button--primary"}`, text: options.confirmLabel });
		const dialog = h(
			"div",
			{ class: "nn-dialog", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "nn-dialog-title", "aria-describedby": "nn-dialog-message" },
			h("h2", { class: "nn-dialog__title", id: "nn-dialog-title", text: options.title }),
			h("p", { class: "nn-dialog__message", id: "nn-dialog-message", text: options.message }),
			h("div", { class: "nn-dialog__actions" }, cancel, confirm),
		);
		const backdrop = h("div", { class: "nn-dialog-backdrop" }, dialog);
		document.body.appendChild(backdrop);
		// For destructive actions the safe choice gets the initial focus,
		// so a stray Enter doesn't delete anything.
		(options.danger ? cancel : confirm).focus();

		function finish(result: boolean): void {
			document.removeEventListener("keydown", onKeyDown, true);
			backdrop.remove();
			if (previouslyFocused?.isConnected) {
				previouslyFocused.focus({ preventScroll: true });
			}
			resolve(result);
		}

		function onKeyDown(event: KeyboardEvent): void {
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				finish(false);
			} else if (event.key === "Tab") {
				// Two focusable buttons - keep Tab cycling between them.
				event.preventDefault();
				(document.activeElement === confirm ? cancel : confirm).focus();
			}
		}

		cancel.addEventListener("click", () => finish(false));
		confirm.addEventListener("click", () => finish(true));
		backdrop.addEventListener("pointerdown", (event) => {
			if (event.target === backdrop) {
				finish(false);
			}
		});
		document.addEventListener("keydown", onKeyDown, true);
	});
}
