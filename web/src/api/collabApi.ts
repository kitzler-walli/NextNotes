import { ocsFetch } from "./ocsClient";

export interface CollabToken {
	token: string;
	permission: "read" | "write";
}

export const collabApi = {
	fetchToken(fileId: number): Promise<CollabToken> {
		return ocsFetch<CollabToken>(`/notes/${fileId}/collab-token`, { method: "POST" });
	},
};
