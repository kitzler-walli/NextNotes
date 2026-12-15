import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import type { AnyExtension } from "@tiptap/core";
import { createAnnotatedImageSchema } from "./annotatedImageSchema.js";
import { createFileAttachmentSchema } from "./fileAttachmentSchema.js";

/**
 * The Y.Doc field/xml-fragment name shared content lives under. Chosen
 * explicitly rather than relying on y-prosemirror's default ("prosemirror")
 * matching @tiptap/extension-collaboration's default ("default") - they
 * don't - so sync-server's conversion calls and the web client's eventual
 * `Collaboration.configure({ document, field })` must both reference this
 * constant rather than either library's implicit default.
 */
export const YJS_CONTENT_FIELD = "default";

/**
 * Single source of truth for the note document schema (Tiptap/ProseMirror
 * extension list). Imported identically by web/ (rendering) and
 * sync-server/ (content.json <-> Y.Doc conversion, from build-order phase
 * 5-6 onward) so the two runtimes can never drift apart on what the schema
 * is.
 *
 * web/'s extensions/annotatedImage/AnnotatedImageNode.ts extends the base
 * schema from createAnnotatedImageSchema() with an interactive NodeView -
 * DOM/canvas code that has no place in a renderer-agnostic shared package -
 * and passes the result in here as `annotatedImageExtension` so the
 * document schema (attrs, parseHTML/renderHTML) still comes from one
 * place. Callers that don't need interactivity (a future sync-server) get
 * the plain schema by leaving the option out. fileAttachmentExtension
 * follows the identical pattern for the fileAttachment node.
 */
export function createExtensions(options?: { annotatedImageExtension?: AnyExtension; fileAttachmentExtension?: AnyExtension }): AnyExtension[] {
	return [
		StarterKit.configure({
			// Collaboration (phase 5-6) replaces the default undo/redo history
			// with Yjs's own, so it's disabled here rather than removed later.
			history: false,
			// Matches the toolbar's own 3-level style picker (Title/Heading/
			// Subheading, see main.ts's "Aa" menu) - levels 4-6 would just be
			// unreachable dead schema surface with no way to produce them.
			heading: { levels: [1, 2, 3] },
		}),
		// Not part of StarterKit - Bold/Italic/Strike are, Underline isn't.
		Underline,
		// TaskItem's own default keyboard/click-to-toggle behavior needs
		// nested: true to allow a checklist item to contain its own
		// sub-list (a plain paragraph-only task item is the more common
		// default, but sub-tasks are a normal thing to want in a note).
		TaskList,
		TaskItem.configure({ nested: true }),
		Table.configure({ resizable: false }),
		TableRow,
		TableHeader,
		TableCell,
		options?.annotatedImageExtension ?? createAnnotatedImageSchema(),
		options?.fileAttachmentExtension ?? createFileAttachmentSchema(),
	];
}
