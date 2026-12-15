import type { AnyExtension } from "@tiptap/core";
import { createAnnotatedImageSchema } from "@nextnotes/shared";
import { createPublicAnnotatedImageView } from "./PublicAnnotatedImageView";

/**
 * Extends the shared schema with a `shapes` attribute that only ever
 * arrives pre-populated from server-provided initial state (see
 * PublicShareTemplateProvider::rewriteAssetReferences()) - it has no
 * parseHTML/renderHTML round-trip because there's nothing to parse it
 * from or serialize it back to; this node only ever renders, it's never
 * edited or saved.
 */
export function createPublicAnnotatedImageNode(): AnyExtension {
	return createAnnotatedImageSchema().extend({
		addAttributes() {
			return {
				...this.parent?.(),
				shapes: {
					default: [],
				},
			};
		},
		addNodeView() {
			return (props) => createPublicAnnotatedImageView(props);
		},
	});
}
