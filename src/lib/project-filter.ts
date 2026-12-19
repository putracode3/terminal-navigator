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
	/** v3.18: keep only projects whose folder is missing (`isInvalid`). */
	invalidOnly?: boolean;
	isInvalid?: (projectId: string) => boolean;
	/** v3.18: keep only projects with uncommitted git changes (`isDirty`). */
	dirtyOnly?: boolean;
	isDirty?: (projectId: string) => boolean;
}

export function filterProjects<P extends FilterableProject>(projects: P[], opts: ProjectFilterOptions): P[] {
	const query = opts.query.trim().toLowerCase();
	return projects
		.filter((p) => query.length === 0 || p.name.toLowerCase().includes(query))
		.filter((p) => !opts.activeOnly || opts.sessionCount(p.id) > 0)
		.filter((p) => !opts.invalidOnly || (opts.isInvalid?.(p.id) ?? false))
		.filter((p) => !opts.dirtyOnly || (opts.isDirty?.(p.id) ?? false));
}

export interface NameSegment {
	text: string;
	match: boolean;
}

/** Splits `name` into alternating plain / matching runs for the sidebar's
 *  match highlight. Same matching rule as `filterProjects` (trimmed,
 *  case-insensitive substring), every non-overlapping occurrence. The
 *  segments always concatenate back to exactly `name`. */
export function splitMatches(name: string, query: string): NameSegment[] {
	const q = query.trim().toLowerCase();
	if (q.length === 0) return [{ text: name, match: false }];
	const lower = name.toLowerCase();
	// toLowerCase can change length for a few characters (e.g. "İ"); indices
	// would then no longer line up with `name`, so don't highlight at all.
	if (lower.length !== name.length) return [{ text: name, match: false }];
	const out: NameSegment[] = [];
	let from = 0;
	for (;;) {
		const at = lower.indexOf(q, from);
		if (at === -1) break;
		if (at > from) out.push({ text: name.slice(from, at), match: false });
		out.push({ text: name.slice(at, at + q.length), match: true });
		from = at + q.length;
	}
	if (from < name.length) out.push({ text: name.slice(from), match: false });
	return out.length > 0 ? out : [{ text: name, match: false }];
}
