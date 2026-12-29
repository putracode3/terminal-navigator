// The branch and the "uncommitted changes" mark on the sidebar's project rows
// (design v3.34). A branch is read from a file and is known for every project.
// Finding changes runs `git`, so that is limited to projects with an open
// terminal (ADR-0016, amendment 2026-12-29); ProjectStatus.svelte does the
// passes over the whole list, this module the updates of single projects.
import { getGitBranch, getGitDirty, type ProjectDto } from "$lib/api";
import { forEachLimited } from "$lib/git-dirty";
import { appStore } from "$lib/stores/app.svelte";
import { terminalStore } from "$lib/stores/terminal.svelte";

type Located = Pick<ProjectDto, "id" | "path">;

/** Branch by project id; projects without one are left out. */
export async function readBranches(projects: Located[]): Promise<Record<string, string>> {
	const branches: Record<string, string> = {};
	await forEachLimited(projects, async ({ id, path }) => {
		const branch = await getGitBranch(path).catch((err) => console.error(`getGitBranch(${path}) failed:`, err));
		if (branch) branches[id] = branch;
	});
	return branches;
}

async function refresh(projectId: string): Promise<void> {
	const project = appStore.allProjects.find((p) => p.id === projectId);
	// The terminal may have been closed while this was waiting.
	if (!project || terminalStore.sessionsForProject(projectId).length === 0) return;
	const [branches, dirty] = await Promise.all([
		readBranches([project]),
		getGitDirty(project.path).catch((err) => console.error(`getGitDirty(${project.path}) failed:`, err)),
	]);
	const { [projectId]: _, ...others } = appStore.projectBranches;
	appStore.projectBranches = { ...others, ...branches };
	const ids = new Set(appStore.dirtyProjectIds);
	if (dirty) ids.add(projectId);
	else ids.delete(projectId);
	appStore.dirtyProjectIds = ids;
}

/** Long enough for `git commit` or `git checkout` to be done after Enter. */
const REFRESH_DELAY_MS = 800;
const waiting = new Map<string, ReturnType<typeof setTimeout>>();

/** Something may have changed in this terminal's project: look again shortly,
 *  once for a burst of calls. */
export function refreshGitSoon(sessionId: string): void {
	const tab = terminalStore.tabs.find((t) => terminalStore.getPaneCwd(t.id, sessionId) !== undefined);
	const projectId = tab?.projectId;
	if (!projectId) return;
	clearTimeout(waiting.get(projectId));
	waiting.set(
		projectId,
		setTimeout(() => {
			waiting.delete(projectId);
			void refresh(projectId);
		}, REFRESH_DELAY_MS),
	);
}
