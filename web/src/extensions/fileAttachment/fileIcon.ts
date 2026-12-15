import type { IconName } from "../../ui/icons";

/** A small, deliberately non-exhaustive extension -> icon lookup - this
 * is decorative (which glyph shows in the chip), not load-bearing the way
 * guessMimetype()/guessExtension() on the PHP side are, so an unknown
 * extension falling back to a generic icon is a fine outcome. */
export function fileIconFor(filename: string): IconName {
	const ext = filename.split(".").pop()?.toLowerCase() ?? "";
	switch (ext) {
		case "pdf":
			return "filePdf";
		case "doc":
		case "docx":
			return "fileWord";
		case "xls":
		case "xlsx":
		case "csv":
			return "fileSpreadsheet";
		case "ppt":
		case "pptx":
			return "filePresentation";
		case "zip":
		case "rar":
		case "7z":
			return "fileArchive";
		case "txt":
		case "md":
			return "fileDocument";
		case "mp3":
		case "wav":
			return "fileAudio";
		case "mp4":
		case "mov":
		case "avi":
			return "fileVideo";
		default:
			return "paperclip";
	}
}

/** e.g. 1536 -> "1.5 KB". Matches how file managers commonly format
 * sizes (binary/1024-based units, one decimal place, no bytes below 1 KB
 * shown as a fraction). */
export function formatFileSize(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	const units = ["KB", "MB", "GB"];
	let value = bytes / 1024;
	let unitIndex = 0;
	while (value >= 1024 && unitIndex < units.length - 1) {
		value /= 1024;
		unitIndex++;
	}
	return `${value.toFixed(1)} ${units[unitIndex]}`;
}
