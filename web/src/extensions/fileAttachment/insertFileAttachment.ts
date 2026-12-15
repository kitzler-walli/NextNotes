import type { Editor } from "@tiptap/core";
import { FILE_ATTACHMENT_NODE_NAME } from "@nextnotes/shared";
import { assetsApi } from "../../api/assetsApi";
import { ensureTextSelectionAfterAtomInsert } from "../selectTextNear";

export interface UploadedAttachment {
	src: string;
	filename: string;
	size: number;
}

/** Uploads the file into the note's bundle (see uploadAnnotatedImage() for why this is split out). */
export async function uploadFileAttachment(fileId: number, file: File): Promise<UploadedAttachment> {
	const { assetId } = await assetsApi.upload(fileId, file, file.name, "attachment");
	return { src: assetsApi.assetUrl(fileId, "attachment", assetId), filename: file.name, size: file.size };
}

/** Inserts a fileAttachment node for an already-uploaded file at `pos`. */
export function insertFileAttachmentAt(editor: Editor, pos: number, attachment: UploadedAttachment): void {
	editor.chain().focus().insertContentAt(pos, { type: FILE_ATTACHMENT_NODE_NAME, attrs: attachment }).run();
	// insertContentAt()'s default "select the end of what was just
	// inserted" resolves to a NodeSelection of the attachment itself when
	// nothing follows it (e.g. inserted at the end of the note) - the very
	// next keystroke would then replace it instead of typing after it.
	ensureTextSelectionAfterAtomInsert(editor, FILE_ATTACHMENT_NODE_NAME);
}

/** Uploads the file into the note's bundle, then inserts a fileAttachment
 * node referencing it - same shape as insertAnnotatedImage.ts. */
export async function insertFileAttachment(editor: Editor, fileId: number, file: File): Promise<void> {
	const attachment = await uploadFileAttachment(fileId, file);
	insertFileAttachmentAt(editor, editor.state.selection.to, attachment);
}
