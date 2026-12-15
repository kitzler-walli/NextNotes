import type { AnyExtension } from "@tiptap/core";
import { createFileAttachmentSchema } from "@nextnotes/shared";
import { createPublicFileAttachmentView } from "./PublicFileAttachmentView";

export function createPublicFileAttachmentNode(): AnyExtension {
	return createFileAttachmentSchema().extend({
		addNodeView() {
			return (props) => createPublicFileAttachmentView(props);
		},
	});
}
