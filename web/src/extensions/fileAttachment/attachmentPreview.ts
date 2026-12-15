/**
 * Opens a note's attachment in Nextcloud's Viewer (the modal the Files app
 * uses) - PDFs via the PDF viewer app, images, videos and audio via the
 * Viewer's own handlers. The page loads the Viewer through its LoadViewer
 * event (PageController::index).
 *
 * Attachments live inside the .nnote bundle, not as files of their own, so
 * the Viewer gets a file info whose `source` is the attachment's URL; the
 * handlers above load from `source` and need nothing else. Office editors
 * need a real file and aren't offered here.
 *
 * The handler is chosen explicitly (openWith): an office connector
 * (OnlyOffice, Euro-Office) registers for application/pdf too, takes over
 * PDFs, and fails on a file without a file id ("FileId is empty").
 */

interface ViewerFileInfo {
	filename: string;
	basename: string;
	mime: string;
	source: string;
	permissions: string;
	hasPreview: boolean;
}

interface NextcloudViewer {
	availableHandlers: { id: string }[];
	openWith(handlerId: string, options: { fileInfo: ViewerFileInfo; list: ViewerFileInfo[]; enableSidebar: boolean }): void;
}

declare global {
	interface Window {
		OCA?: { Viewer?: NextcloudViewer };
	}
}

/** Types whose Viewer handler loads straight from a URL, with that
 * handler's id: "pdf" is the PDF viewer app's, the others the Viewer's own.
 * Deliberately not everything the Viewer knows: its text editor and office
 * handlers work on real files only. */
const PREVIEW_TYPES: Record<string, { mime: string; handler: string }> = {
	pdf: { mime: "application/pdf", handler: "pdf" },
	png: { mime: "image/png", handler: "images" },
	jpg: { mime: "image/jpeg", handler: "images" },
	jpeg: { mime: "image/jpeg", handler: "images" },
	gif: { mime: "image/gif", handler: "images" },
	webp: { mime: "image/webp", handler: "images" },
	avif: { mime: "image/avif", handler: "images" },
	bmp: { mime: "image/bmp", handler: "images" },
	svg: { mime: "image/svg+xml", handler: "images" },
	mp4: { mime: "video/mp4", handler: "videos" },
	m4v: { mime: "video/mp4", handler: "videos" },
	webm: { mime: "video/webm", handler: "videos" },
	mov: { mime: "video/quicktime", handler: "videos" },
	mp3: { mime: "audio/mpeg", handler: "audios" },
	m4a: { mime: "audio/mp4", handler: "audios" },
	ogg: { mime: "audio/ogg", handler: "audios" },
	oga: { mime: "audio/ogg", handler: "audios" },
	wav: { mime: "audio/wav", handler: "audios" },
	flac: { mime: "audio/flac", handler: "audios" },
};

function previewType(filename: string): { mime: string; handler: string } | null {
	const extension = filename.split(".").pop()?.toLowerCase() ?? "";
	return PREVIEW_TYPES[extension] ?? null;
}

/** Whether this attachment can open in the Viewer on this page: the handler
 * for its type is installed (not in the native apps or on public share
 * pages, which have no Viewer). */
export function canPreviewAttachment(filename: string): boolean {
	const type = previewType(filename);
	const handlers = window.OCA?.Viewer?.availableHandlers ?? [];
	return type !== null && handlers.some((handler) => handler.id === type.handler);
}

export function previewAttachment(href: string, filename: string): void {
	const type = previewType(filename);
	const viewer = window.OCA?.Viewer;
	if (!type || !viewer) {
		return;
	}
	const { mime } = type;
	const fileInfo: ViewerFileInfo = {
		// Only an identifier for the Viewer here (it never fetches it,
		// since a list is given) - unique per attachment.
		filename: new URL(href, window.location.href).pathname,
		basename: filename,
		mime,
		source: new URL(href, window.location.href).href,
		permissions: "R",
		hasPreview: false,
	};
	viewer.openWith(type.handler, { fileInfo, list: [fileInfo], enableSidebar: false });
}
