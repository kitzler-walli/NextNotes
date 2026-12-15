import type { AnyExtension } from "@tiptap/core";
import { createAnnotatedImageSchema } from "@nextnotes/shared";
import { createAnnotatedImageView } from "./AnnotatedImageView";

/**
 * Extends the shared, renderer-agnostic schema with the interactive DOM
 * NodeView. fileId is bound via closure (not editor storage) since a new
 * Editor is created per-note already (see createEditor's call sites) -
 * simpler than adding a whole storage-plumbing extension for one value.
 */
export function createAnnotatedImageNode(fileId: number): AnyExtension {
	return createAnnotatedImageSchema().extend({
		addNodeView() {
			return (props) => createAnnotatedImageView(props, fileId);
		},
	});
}
