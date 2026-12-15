import { ocsFetch } from "./ocsClient";

export interface Notebook {
	name: string;
	/** Relative to the user's own files root, e.g. "/Notes" or "/Notes/Work/Clients" - matches NoteSummary.folder. */
	path: string;
	/** The containing notebook's path; null for the default "/Notes" root. */
	parent: string | null;
}

/**
 * A notebook is a folder under the fixed "/Notes" root, and notebooks nest
 * like folders do - so they're addressed by path. See NotebookController.php.
 */
export const notebooksApi = {
	/** Every notebook, flat, the root included - parents before children. */
	list(): Promise<Notebook[]> {
		return ocsFetch<Notebook[]>("/notebooks");
	},

	create(name: string, parent: string): Promise<Notebook> {
		return ocsFetch<Notebook>("/notebooks", {
			method: "POST",
			body: new URLSearchParams({ name, parent }),
		});
	},

	/** Renames the notebook's folder; notebooks and notes inside move along.
	 * The default "/Notes" root can't be renamed. */
	rename(path: string, newName: string): Promise<Notebook> {
		return ocsFetch<Notebook>("/notebooks/rename", {
			method: "PUT",
			body: new URLSearchParams({ path, newName }),
		});
	},

	/** Moves the notebook, with everything in it, into `parent`. */
	move(path: string, parent: string): Promise<Notebook> {
		return ocsFetch<Notebook>("/notebooks/move", {
			method: "PUT",
			body: new URLSearchParams({ path, parent }),
		});
	},

	/** Moves the notebook - its sub-notebooks and every note in them - to
	 * the trash together, like deleting any other folder. */
	delete(path: string): Promise<void> {
		return ocsFetch<void>(`/notebooks?path=${encodeURIComponent(path)}`, { method: "DELETE" });
	},
};
