import { loadState } from "./initialState";
import { h } from "./ui/dom";
import { t } from "./i18n";

interface SetupState {
	configured: boolean;
	/** Only for administrators: Administration settings -> NextNotes. */
	adminSettingsUrl: string | null;
}

/**
 * NextNotes needs its sync server (see docs/INSTALL.md). Until an
 * administrator has entered where it is, no note can be opened - so the
 * page says that instead of showing an app that fails on the first click.
 * Returns true when it took over the page.
 */
export function showSetupNoticeIfNeeded(root: HTMLElement): boolean {
	const setup = loadState<SetupState>("nextnotes", "setup", { configured: true, adminSettingsUrl: null });
	if (setup.configured) {
		return false;
	}
	const notice = h(
		"div",
		{ class: "nn-setup-notice" },
		h("h2", { text: t("NextNotes isn't set up yet") }),
		h("p", {
			text: setup.adminSettingsUrl
				? t("NextNotes needs its sync server to open notes. Enter its address and secret in the administration settings; the page there checks each step.")
				: t("NextNotes needs one more step on this server before notes can be opened. Please ask your administrator to finish the setup."),
		}),
	);
	if (setup.adminSettingsUrl) {
		notice.append(h("a", { class: "button primary", href: setup.adminSettingsUrl, text: t("Open NextNotes settings") }));
	}
	root.replaceChildren(notice);
	return true;
}
