// The one definition of "which projects does the sidebar's flat filtered view
// show" — shared by Sidebar.svelte (to render the list) and TitleBar.svelte
// (to show the "3/24" result count), so the count can never disagree with the
// list it describes (components.md, Search field & clear control, v3.13).

export interface FilterableProject {
	id: string;
	name: string;
}

export interface ProjectFilterOptions {
	/** Raw search text; trimmed here, matched case-insensitively against the name. */
	query: string;
	/** Active-only filter: keep projects with at least one open session. */
	activeOnly: boolean;
	/** Number of open sessions for a project id. */
	sessionCount: (projectId: string) => number;
}

export function filterProjects<P extends FilterableProject>(projects: P[], opts: ProjectFilterOptions): P[] {
	const query = opts.query.trim().toLowerCase();
	return projects
		.filter((p) => query.length === 0 || p.name.toLowerCase().includes(query))
		.filter((p) => !opts.activeOnly || opts.sessionCount(p.id) > 0);
}
