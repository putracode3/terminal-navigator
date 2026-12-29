// FR-22: a desktop notification when a long command finishes in a pane the user
// is not looking at. The backend notices the finish (it can see every pane's
// foreground process); only the frontend knows what is on screen.
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { errorMessage, showNotification } from "$lib/api";
import { focusActiveTerminal } from "$lib/focus-active-terminal";
import { refreshGitSoon } from "$lib/project-git";
import { settingsStore } from "$lib/stores/settings.svelte";
import { terminalStore, type TabState } from "$lib/stores/terminal.svelte";

interface CommandFinished {
	sessionId: string;
	command: string;
	seconds: number;
}

export function formatDuration(seconds: number): string {
	const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
	if (h > 0) return `${h}h ${m}m`;
	if (m > 0) return `${m}m ${s}s`;
	return `${s}s`;
}

function tabOf(sessionId: string): TabState | undefined {
	return terminalStore.tabs.find((tab) => terminalStore.getPaneCwd(tab.id, sessionId) !== undefined);
}

async function onCommandFinished({ sessionId, command, seconds }: CommandFinished): Promise<void> {
	refreshGitSoon(sessionId);
	if (!settingsStore.notifyCommandFinished) return;
	const tab = tabOf(sessionId);
	if (!tab) return;
	if (tab.id === terminalStore.activeTabId && (await getCurrentWindow().isFocused())) return;
	await showNotification(sessionId, `${command || "Command"} finished`, `${tab.projectName} · ${formatDuration(seconds)}`);
}

function onNotificationActivated(sessionId: string): void {
	const tab = tabOf(sessionId);
	if (!tab) return;
	terminalStore.setActiveTab(tab.id);
	terminalStore.focusPane(tab.id, sessionId);
	focusActiveTerminal();
}

/** Call once at startup. */
export async function startCommandNotifications(): Promise<void> {
	await listen<CommandFinished>("command-finished", (event) =>
		onCommandFinished(event.payload).catch((err) => console.error("notifying failed:", errorMessage(err))),
	);
	await listen<string>("notification-activated", (event) => onNotificationActivated(event.payload));
}
