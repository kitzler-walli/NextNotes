import { ocsFetch } from "./api/ocsClient";

/**
 * Demo mode only (see host.ts isDemoHost): on a server, the sync server
 * derives a note's title and preview from what was typed and stores them
 * for the note list. The demo has no sync server, so the page tells the
 * demo backend itself - otherwise the next list refresh would bring the
 * old title back.
 */
const timers = new Map<number, ReturnType<typeof setTimeout>>();

export function reportDemoSummary(fileId: number, title: string, excerpt: string): void {
	if (fileId <= 0) {
		return;
	}
	clearTimeout(timers.get(fileId));
	timers.set(
		fileId,
		setTimeout(() => {
			timers.delete(fileId);
			void ocsFetch(`/notes/${fileId}/demo-summary`, { method: "PUT", body: new URLSearchParams({ title, excerpt }) }).catch(() => undefined);
		}, 400),
	);
}
