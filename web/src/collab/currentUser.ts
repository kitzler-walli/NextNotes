import { hostUser } from "../host";
import { t } from "../i18n";

const CURSOR_COLORS = ["#e57373", "#64b5f6", "#81c784", "#ffb74d", "#ba68c8", "#4db6ac", "#f06292", "#a1887f"];

function colorForUid(uid: string): string {
	let hash = 0;
	for (let i = 0; i < uid.length; i += 1) {
		hash = (hash * 31 + uid.charCodeAt(i)) | 0;
	}
	return CURSOR_COLORS[Math.abs(hash) % CURSOR_COLORS.length];
}

export interface CollabUser {
	name: string;
	color: string;
}

/** Best-effort - falls back to a generic label outside a real Nextcloud session (e.g. local dev tooling). */
export function currentCollabUser(): CollabUser {
	const user = hostUser();
	const name = user?.displayName ?? t("Anonymous");
	const uid = user?.uid ?? name;
	return { name, color: colorForUid(uid) };
}
