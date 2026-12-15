import { Editor, type JSONContent } from "@tiptap/core";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCursor from "@tiptap/extension-collaboration-cursor";
import { createExtensions, YJS_CONTENT_FIELD } from "@nextnotes/shared";
import { createAnnotatedImageNode } from "../extensions/annotatedImage/AnnotatedImageNode";
import { createFileAttachmentNode } from "../extensions/fileAttachment/FileAttachmentNode";
import { createPasteFilesExtension } from "../extensions/pasteFiles";
import { openNoteCollabSession, type NoteCollabSession } from "../collab/provider";
import { currentCollabUser } from "../collab/currentUser";

export interface CreateEditorOptions {
	/** Which note this editor instance belongs to - both the annotatedImage
	 * node (asset/ink reads+writes) and the collab session need it. */
	fileId: number;
	/** Fires on every document change, for e.g. an optimistic list title
	 * update. `local` is false for changes that arrived through Yjs (the
	 * initial sync when opening a note, or a collaborator's edit) - only a
	 * local edit means "this user just modified the note". Saving itself is
	 * automatic via Yjs/Hocuspocus (see NextcloudPersistence server-side). */
	onUpdate?: (json: JSONContent, local: boolean) => void;
}

export interface EditorHandle {
	editor: Editor;
	session: NoteCollabSession;
	/** Resolves once the note's content has synced in from the server. */
	synced: Promise<void>;
	/** Resolves once there's content to show - the offline copy on this
	 * device or the server's state, whichever comes first. */
	ready: NoteCollabSession["ready"];
	destroy(): void;
}

export function createEditor(element: HTMLElement, options: CreateEditorOptions): EditorHandle {
	const session = openNoteCollabSession(options.fileId);

	const editor = new Editor({
		element,
		extensions: [
			...createExtensions({
				annotatedImageExtension: createAnnotatedImageNode(options.fileId),
				fileAttachmentExtension: createFileAttachmentNode(),
			}),
			createPasteFilesExtension(options.fileId),
			Collaboration.configure({ document: session.document, field: YJS_CONTENT_FIELD }),
			// Presence needs a live connection - a note created offline has none yet.
			...(session.provider ? [CollaborationCursor.configure({ provider: session.provider, user: currentCollabUser() })] : []),
		],
		onUpdate: ({ editor: updatedEditor, transaction }) => {
			// y-prosemirror tags transactions it applies from the Y.Doc with a
			// meta under its "y-sync" PluginKey (key string "y-sync$", or
			// "y-sync$1"... if the plugin key was instantiated more than once).
			// Normalization passes that run right after a sync aren't tagged,
			// so additionally require the editor to be focused - a change the
			// user didn't make while typing here isn't "their" edit.
			const meta = (transaction as unknown as { meta: Record<string, { isChangeOrigin?: boolean } | undefined> }).meta ?? {};
			const fromYjs = Object.keys(meta).some((key) => key.startsWith("y-sync$") && meta[key]?.isChangeOrigin === true);
			options.onUpdate?.(updatedEditor.getJSON(), !fromYjs && updatedEditor.isFocused);
		},
	});

	// The server's connection.readOnly (see NextcloudAuth) is what actually
	// blocks a write from persisting - this is only the UX layer, so a
	// read-only viewer doesn't get a false impression they can type.
	const applyPermission = (permission: ReturnType<NoteCollabSession["getPermission"]>) => {
		editor.setEditable(permission === "write");
	};
	session.ready.then(() => applyPermission(session.getPermission()));
	session.onPermissionChange(applyPermission);

	return {
		editor,
		session,
		synced: session.synced,
		ready: session.ready,
		destroy() {
			editor.destroy();
			session.destroy();
		},
	};
}
