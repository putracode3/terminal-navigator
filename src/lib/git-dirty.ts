import { getGitDirty } from "$lib/api";

const CONCURRENCY = 4; // token-exempt: bound on simultaneous `git` processes

export async function forEachLimited<T>(items: T[], visit: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	async function worker() {
		while (next < items.length) await visit(items[next++]);
	}
	await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}

/** Ids of the given projects whose git work tree has uncommitted changes.
 *  Runs at most `CONCURRENCY` probes at once (each spawns a `git` process in
 *  the backend), and treats a failed or "unknown" (`null`) probe as *not*
 *  dirty — it simply won't match the filter — rather than aborting the pass. */
export async function findDirtyProjects(projects: { id: string; path: string }[]): Promise<Set<string>> {
	const dirty = new Set<string>();
	await forEachLimited(projects, async (p) => {
		try {
			if ((await getGitDirty(p.path)) === true) dirty.add(p.id);
		} catch (err) {
			console.error(`getGitDirty(${p.path}) failed:`, err);
		}
	});
	return dirty;
}
