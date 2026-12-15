import type { AnyExtension } from "@tiptap/core";
import { createFileAttachmentSchema } from "@nextnotes/shared";
import { createFileAttachmentView } from "./FileAttachmentView";

/** Extends the shared schema with the interactive DOM NodeView - same
 * split as AnnotatedImageNode.ts. */
export function createFileAttachmentNode(): AnyExtension {
	return createFileAttachmentSchema().extend({
		addNodeView() {
			return (props) => createFileAttachmentView(props);
		},
	});
}
