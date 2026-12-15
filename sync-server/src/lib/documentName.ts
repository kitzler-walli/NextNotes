const DOCUMENT_NAME_PATTERN = /^note-(\d+)$/;

export function documentNameFor(fileId: number): string {
	return `note-${fileId}`;
}

export function fileIdFromDocumentName(documentName: string): number {
	const match = DOCUMENT_NAME_PATTERN.exec(documentName);
	if (!match) {
		throw new Error(`Not a note document name: ${documentName}`);
	}
	return Number(match[1]);
}
