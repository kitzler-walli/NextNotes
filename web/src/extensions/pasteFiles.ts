import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { showToast } from "../ui/toast";
import { insertAnnotatedImageAt, readImageDimensions, uploadAnnotatedImage, type UploadedImage } from "./annotatedImage/insertAnnotatedImage";
import { insertFileAttachmentAt, uploadFileAttachment, type UploadedAttachment } from "./fileAttachment/insertFileAttachment";
import { isNetworkError, isOnline, NetworkError } from "../offline/connectivity";
import { outbox, resolveFileId } from "../offline/outbox";
import { notifyOutboxChanged, PENDING_PREFIX, storePendingAsset } from "../offline/pendingAssets";
import { UploadTooLargeError } from "../api/assetsApi";
import { formatFileSize } from "./fileAttachment/fileIcon";
import { t } from "../i18n";

/** Image types the browser can render inline - anything else (HEIC, TIFF,
 * PSD…) becomes an attachment rather than a broken image. */
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml", "image/avif", "image/bmp"]);

interface PlaceholderMeta {
	add?: { id: string; pos: number; file: File };
	remove?: { id: string };
}

const uploadPlaceholderKey = new PluginKey<DecorationSet>("nnUploadPlaceholder");

/** Pasted clipboard images usually arrive as a nameless "image.png" -
 * give them a name that still means something as a file in the bundle. */
function withUsefulName(file: File): File {
	if (file.name && file.name !== "image.png" && file.name !== "blob") {
		return file;
	}
	const extension = file.type.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") ?? "png";
	const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, ".");
	return new File([file], `${t("Pasted image {stamp}", { stamp })}.${extension}`, { type: file.type, lastModified: Date.now() });
}

function renderPlaceholder(file: File): HTMLElement {
	const el = document.createElement("div");
	el.className = "nn-upload-placeholder";
	el.setAttribute("contenteditable", "false");
	if (INLINE_IMAGE_TYPES.has(file.type)) {
		const img = document.createElement("img");
		const url = URL.createObjectURL(file);
		img.src = url;
		img.alt = "";
		// The object URL is only needed until the real image replaces this.
		img.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
		el.appendChild(img);
	}
	const status = document.createElement("div");
	status.className = "nn-upload-placeholder__status";
	status.setAttribute("role", "status");
	const spinner = document.createElement("span");
	spinner.className = "nn-spinner";
	spinner.setAttribute("aria-hidden", "true");
	const label = document.createElement("span");
	label.textContent = INLINE_IMAGE_TYPES.has(file.type) ? t("Uploading image…") : t("Uploading {filename}…", { filename: file.name });
	status.append(spinner, label);
	el.appendChild(status);
	return el;
}

function findPlaceholder(view: EditorView, id: string): number | null {
	const set = uploadPlaceholderKey.getState(view.state);
	const found = set?.find(undefined, undefined, (spec) => spec.id === id);
	return found && found.length > 0 ? found[0].from : null;
}

/** True while a drag carries files from outside the browser (Finder,
 * desktop) - as opposed to dragging text, an image inside the note, or a
 * note row onto a notebook. */
export function isFileDrag(event: DragEvent): boolean {
	return Array.from(event.dataTransfer?.types ?? []).includes("Files");
}

/** Uploads each file behind a placeholder at `pos`, then swaps in the real
 * node wherever that placeholder has moved to by then (the user - or a
 * collaborator - may keep typing while it uploads). */
/** `asAttachments` keeps even images as file attachments (the toolbar's
 * "Attach a file" button). */
export function uploadFiles(editor: Editor, noteId: number, files: File[], pos: number, options: { asAttachments?: boolean } = {}): void {
	const { view } = editor;
	const fileId = resolveFileId(noteId);
	// Reverse, so each placeholder at the same position lands in front of
	// the previous one and the final order matches the pasted order.
	const jobs = [...files].reverse().map((raw) => {
		const file = withUsefulName(raw);
		const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
		view.dispatch(view.state.tr.setMeta(uploadPlaceholderKey, { add: { id, pos, file } } satisfies PlaceholderMeta));
		return { id, file };
	});

	for (const { id, file } of jobs.reverse()) {
		const isImage = !options.asAttachments && INLINE_IMAGE_TYPES.has(file.type);
		const insert = (uploaded: UploadedImage | UploadedAttachment) => {
			if (editor.isDestroyed) {
				return;
			}
			const at = findPlaceholder(view, id);
			view.dispatch(view.state.tr.setMeta(uploadPlaceholderKey, { remove: { id } } satisfies PlaceholderMeta));
			if (at === null) {
				return;
			}
			if (isImage) {
				insertAnnotatedImageAt(editor, at, uploaded as UploadedImage);
			} else {
				insertFileAttachmentAt(editor, at, uploaded as UploadedAttachment);
			}
		};
		// Offline (or a note that only exists on this device so far): keep
		// the file locally and upload it when the connection is back.
		const upload = !isOnline() || fileId < 0 ? Promise.reject(new NetworkError()) : isImage ? uploadAnnotatedImage(fileId, file) : uploadFileAttachment(fileId, file);
		void upload
			.catch(async (error) => {
				if (!isNetworkError(error)) {
					throw error;
				}
				return addOffline(fileId, file, isImage);
			})
			.then(insert)
			.catch((error) => {
				if (!editor.isDestroyed) {
					view.dispatch(view.state.tr.setMeta(uploadPlaceholderKey, { remove: { id } } satisfies PlaceholderMeta));
				}
				showToast(uploadFailureMessage(isImage ? { kind: "image" } : { kind: "file", filename: file.name }, error), "error");
			});
	}
}

/** What an upload that failed was: a pasted/inserted image, a file, or a
 * file that had been added offline and is uploaded later. */
export type FailedUpload = { kind: "image" } | { kind: "file" | "offlineFile"; filename: string };

/** "Couldn't add …" with the reason, when it's one the user can act on.
 * Two whole clauses - what failed, and why - so each translates as one. */
export function uploadFailureMessage(upload: FailedUpload, error: unknown): string {
	const what =
		upload.kind === "image"
			? t("Couldn't add the image")
			: upload.kind === "file"
				? t("Couldn't add \"{filename}\"", { filename: upload.filename })
				: t("Couldn't add \"{filename}\" (added offline)", { filename: upload.filename });
	let reason = t("the upload failed");
	if (error instanceof UploadTooLargeError) {
		const size = formatFileSize(error.size);
		reason = error.maxBytes
			? t("it's {size}, the server accepts up to {limit} per file", { size, limit: formatFileSize(error.maxBytes) })
			: t("it's {size}, that's more than the server accepts", { size });
	}
	return t("{what} - {reason}.", { what, reason });
}

/** Keeps a file added offline on this device and queues its upload. */
async function addOffline(fileId: number, file: File, isImage: boolean): Promise<UploadedImage | UploadedAttachment> {
	const src = await storePendingAsset(file);
	await outbox.enqueue({ kind: "uploadAsset", fileId, blobKey: src.slice(PENDING_PREFIX.length), filename: file.name, assetKind: isImage ? "asset" : "attachment" });
	notifyOutboxChanged();
	if (isImage) {
		const dimensions = await readImageDimensions(file);
		return { src, intrinsicWidth: dimensions.width, intrinsicHeight: dimensions.height };
	}
	return { src, filename: file.name, size: file.size };
}

/** Files carried by a paste, or null when the paste should be left to
 * ProseMirror's normal handling. Copying part of a web page puts both rich
 * text and image files on the clipboard - that's a text paste. Copying an
 * image itself (screenshot, "Copy image", Preview) carries no text. */
function filesFromClipboard(data: DataTransfer | null): File[] | null {
	if (!data) {
		return null;
	}
	const files = Array.from(data.files ?? []);
	if (files.length === 0) {
		for (const item of Array.from(data.items ?? [])) {
			const file = item.kind === "file" ? item.getAsFile() : null;
			if (file) {
				files.push(file);
			}
		}
	}
	if (files.length === 0) {
		return null;
	}
	if (data.getData("text/plain").trim() !== "") {
		return null;
	}
	return files;
}

/**
 * Paste or drop images and files straight into a note: images become
 * annotatable image nodes, anything else a file attachment - the same
 * nodes the toolbar's Insert image / Attach file buttons create.
 */
export function createPasteFilesExtension(fileId: number): Extension {
	return Extension.create({
		name: "nnPasteFiles",

		addProseMirrorPlugins() {
			const editor = this.editor;
			return [
				new Plugin<DecorationSet>({
					key: uploadPlaceholderKey,
					state: {
						init: () => DecorationSet.empty,
						apply(tr, set) {
							let next = set.map(tr.mapping, tr.doc);
							const meta = tr.getMeta(uploadPlaceholderKey) as PlaceholderMeta | undefined;
							if (meta?.add) {
								const { id, pos, file } = meta.add;
								const widget = Decoration.widget(Math.min(pos, tr.doc.content.size), () => renderPlaceholder(file), { id, side: -1 });
								next = next.add(tr.doc, [widget]);
							} else if (meta?.remove) {
								const { id } = meta.remove;
								next = next.remove(next.find(undefined, undefined, (spec) => spec.id === id));
							}
							return next;
						},
					},
					props: {
						decorations(state) {
							return uploadPlaceholderKey.getState(state);
						},
						handlePaste(view, event) {
							if (!view.editable) {
								return false;
							}
							const files = filesFromClipboard(event.clipboardData);
							if (!files) {
								return false;
							}
							event.preventDefault();
							// A paste replaces the selection, like pasting text would.
							const { from, to } = view.state.selection;
							if (from !== to) {
								view.dispatch(view.state.tr.deleteSelection());
							}
							uploadFiles(editor, fileId, files, view.state.selection.from);
							return true;
						},
						handleDrop(view, event, _slice, moved) {
							// `moved` is an in-editor drag (e.g. repositioning an image) -
							// ProseMirror's own handling is right for that.
							const files = Array.from(event.dataTransfer?.files ?? []);
							if (moved || !view.editable || files.length === 0) {
								return false;
							}
							event.preventDefault();
							const target = view.posAtCoords({ left: event.clientX, top: event.clientY });
							uploadFiles(editor, fileId, files, target?.pos ?? view.state.selection.from);
							return true;
						},
					},
				}),
			];
		},
	});
}
