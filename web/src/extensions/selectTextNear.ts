import type { Editor, ChainedCommands } from "@tiptap/core";
import { AllSelection, NodeSelection, Selection } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

/**
 * Resolves to the nearest actual TEXT position from `pos`, searching
 * `bias` direction first and falling back to the opposite direction (and
 * finally to selecting the whole document, for the degenerate case of a
 * document with no text position anywhere at all).
 *
 * `TextSelection.near($pos, bias)` is NOT sufficient here despite the
 * name: `near` is inherited, unmodified, from the base `Selection` class,
 * and that inherited implementation's `findFrom` call defaults to
 * accepting ANY selectable position - including an atom node's own
 * NodeSelection - not specifically a text one. Only calling
 * `Selection.findFrom` directly with its third argument (`textOnly:
 * true`) actually restricts the search to skip atom nodes.
 */
function findTextSelection(doc: ProseMirrorNode, pos: number, bias: 1 | -1): Selection {
	const resolved = doc.resolve(Math.max(0, Math.min(pos, doc.content.size)));
	return Selection.findFrom(resolved, bias, true) ?? Selection.findFrom(resolved, -bias, true) ?? new AllSelection(doc);
}

/**
 * Appends a step that moves the selection to the nearest text position
 * at `pos` - for use right after deleting an atom node (annotatedImage/
 * fileAttachment), where ProseMirror's own default post-delete selection
 * mapping can otherwise land on a *different* neighboring atom node
 * (observed deleting one of two attachments/images placed back-to-back)
 * instead of a plain text position - invisible, and the very next
 * keystroke would then delete that neighbor too.
 */
export function selectTextNear(chain: ChainedCommands, pos: number, bias: 1 | -1 = 1): ChainedCommands {
	return chain.command(({ tr, dispatch }) => {
		if (dispatch) {
			tr.setSelection(findTextSelection(tr.doc, pos, bias));
		}
		return true;
	});
}

/**
 * Call right after inserting an atom node (annotatedImage/
 * fileAttachment) and running that transaction on its own.
 * insertContentAt()'s own default selection placement already tells us
 * everything needed: if there was a valid text position after the
 * inserted atom, the resulting selection is already a normal
 * TextSelection there and this is a no-op; if there was NOTHING after it
 * (the atom is now the last thing in the document), ProseMirror instead
 * leaves a NodeSelection of the atom itself, and the very next keystroke
 * would replace it outright.
 *
 * This deliberately does NOT try to *predict* which case applies ahead
 * of time via position arithmetic on the pre-insert selection (an
 * earlier version of this fix did, and it was wrong: insertContentAt can
 * replace an empty textblock outright rather than inserting alongside
 * it - e.g. attaching a file to a brand-new, still-empty note - which
 * shifts the atom's real resulting position in ways that arithmetic on
 * the old position doesn't account for, and threw a RangeError there).
 * Inspecting the actual resulting state instead of guessing sidesteps
 * that entirely.
 */
export function ensureTextSelectionAfterAtomInsert(editor: Editor, nodeTypeName: string): void {
	const { selection } = editor.state;
	if (!(selection instanceof NodeSelection) || selection.node.type.name !== nodeTypeName) {
		return;
	}
	const afterPos = selection.from + selection.node.nodeSize;
	editor.chain().insertContentAt(afterPos, { type: "paragraph" }).setTextSelection(afterPos + 1).run();
}
