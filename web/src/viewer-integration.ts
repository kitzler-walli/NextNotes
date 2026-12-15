import { registerHandler } from "@nextcloud/viewer";
import { createEditor, type EditorHandle } from "./editor/createEditor";
import "./style.css";

/**
 * A plain Vue 2 Options-API object, not an SFC - it's executed by Viewer's
 * own already-running Vue instance (Viewer does <component :is="..." />
 * internally), so this file never needs to bundle or import Vue itself.
 *
 * The prop/event contract here was verified empirically against the live
 * handler (@nextcloud/viewer 1.0.0's registerHandler, the Vue-2-component
 * based API - not the newer unreleased tagname-based one, whose docs
 * describe a different, nested `file` node prop and `loaded`/`errored`
 * event names that do NOT apply here): Viewer passes flat props including
 * `fileid`, `mime`, `filename`, and expects `update:loaded` / `error`
 * events, not `loaded` / `errored`.
 */
interface ViewerHandlerInstance {
	fileid: number;
	handle: EditorHandle | null;
	$el: HTMLElement;
	$emit: (event: string, ...args: unknown[]) => void;
}

type CreateElement = (tag: string, data?: Record<string, unknown>) => unknown;

const NextNotesViewerHandler = {
	name: "NextNotesViewerHandler",
	inheritAttrs: false,
	props: {
		fileid: { type: Number, required: true },
	},
	data() {
		return { handle: null as EditorHandle | null };
	},
	mounted(this: ViewerHandlerInstance): void {
		this.handle = createEditor(this.$el, { fileId: this.fileid });
		this.handle.ready
			.then(() => this.$emit("update:loaded", true))
			.catch((error: unknown) => {
				this.$emit("error", error instanceof Error ? error : new Error(String(error)));
			});
	},
	beforeDestroy(this: ViewerHandlerInstance): void {
		this.handle?.destroy();
	},
	render(h: CreateElement): unknown {
		return h("div", { class: "nextnotes-viewer-handler" });
	},
};

registerHandler({
	id: "nextnotes",
	mimes: ["application/x-nextnotes"],
	// registerHandler's IHandler.component is typed against Vue 2's own
	// Component type; NextNotesViewerHandler satisfies that shape at
	// runtime without us needing to import Vue's types to prove it here.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	component: NextNotesViewerHandler as any,
});
