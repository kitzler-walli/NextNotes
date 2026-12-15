import type { Editor } from "@tiptap/core";
import { ANNOTATED_IMAGE_NODE_NAME } from "@nextnotes/shared";
import { assetsApi } from "../../api/assetsApi";
import { ensureTextSelectionAfterAtomInsert } from "../selectTextNear";

export function readImageDimensions(file: File): Promise<{ width: number; height: number }> {
	return new Promise((resolve, reject) => {
		const img = new Image();
		const objectUrl = URL.createObjectURL(file);
		img.onload = () => {
			resolve({ width: img.naturalWidth, height: img.naturalHeight });
			URL.revokeObjectURL(objectUrl);
		};
		img.onerror = () => {
			reject(new Error("Unable to read image dimensions"));
			URL.revokeObjectURL(objectUrl);
		};
		img.src = objectUrl;
	});
}

export interface UploadedImage {
	src: string;
	intrinsicWidth: number;
	intrinsicHeight: number;
}

/** Uploads the image into the note's bundle - the network half of
 * insertAnnotatedImage(), split out so paste/drop can show a placeholder
 * while it runs and insert the node wherever that placeholder ended up. */
export async function uploadAnnotatedImage(fileId: number, file: File): Promise<UploadedImage> {
	const [{ assetId }, dimensions] = await Promise.all([assetsApi.upload(fileId, file, file.name, "asset"), readImageDimensions(file)]);
	return { src: assetsApi.assetUrl(fileId, "asset", assetId), intrinsicWidth: dimensions.width, intrinsicHeight: dimensions.height };
}

/** Inserts an annotatedImage node for an already-uploaded image at `pos`. */
export function insertAnnotatedImageAt(editor: Editor, pos: number, image: UploadedImage): void {
	editor
		.chain()
		.focus()
		.insertContentAt(pos, {
			type: ANNOTATED_IMAGE_NODE_NAME,
			attrs: { ...image, shapesRef: null, displayWidth: null },
		})
		.run();
	// insertContentAt()'s default "select the end of what was just
	// inserted" resolves to a NodeSelection of the image itself when
	// nothing follows it (e.g. inserted at the end of the note) - the very
	// next keystroke would then replace it instead of typing after it.
	ensureTextSelectionAfterAtomInsert(editor, ANNOTATED_IMAGE_NODE_NAME);
}

/** Uploads the image into the note's bundle, then inserts an annotatedImage node referencing it. */
export async function insertAnnotatedImage(editor: Editor, fileId: number, file: File): Promise<void> {
	const image = await uploadAnnotatedImage(fileId, file);
	// insertContent() replaces the current selection outright, which for a
	// paragraph-full of selected text meant "insert an image" silently
	// deleted everything that was selected. Inserting at the selection's
	// end instead keeps existing text intact and adds the image right
	// after it, matching how e.g. Notion/Google Docs treat a block insert.
	insertAnnotatedImageAt(editor, editor.state.selection.to, image);
}
