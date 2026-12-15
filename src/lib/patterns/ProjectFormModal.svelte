<script lang="ts">
	import { open as openDialog } from "@tauri-apps/plugin-dialog";
	import Modal from "$lib/components/Modal.svelte";
	import Input from "$lib/components/Input.svelte";
	import Textarea from "$lib/components/Textarea.svelte";
	import Button from "$lib/components/Button.svelte";
	import { addProject, updateProject, errorMessage, listSidebarEntries, type FolderDto, type ProjectDto } from "$lib/api";
	import { appStore } from "$lib/stores/app.svelte";
	import { settingsStore } from "$lib/stores/settings.svelte";

	let {
		open,
		project,
		destinationFolder,
		onClose,
	}: {
		open: boolean;
		project?: ProjectDto;
		/** FR-11 "Add project here" (design v3.7): the folder this project is
		 *  being created directly inside, fixed by the folder's Menu. Renders
		 *  as one muted statement above Name — no picker, no clear affordance
		 *  (choosing a different destination stays a drag). Undefined for the
		 *  Title Bar's plain "+ Add project" and for every edit. */
		destinationFolder?: FolderDto;
		onClose: () => void;
	} = $props();

	let name = $state("");
	let path = $state("");
	let commandsText = $state("");
	let notes = $state("");
	let pathError = $state("");
	let saving = $state(false);

	let initial = { name: "", path: "", commandsText: "", notes: "" };
	const dirty = $derived(
		name !== initial.name ||
			path !== initial.path ||
			commandsText !== initial.commandsText ||
			notes !== initial.notes,
	);

	// FR-01 edge case: duplicate paths are allowed but should warn, not block.
	const duplicateWarning = $derived.by(() => {
		const trimmed = path.trim();
		if (!trimmed) return "";
		const clash = appStore.allProjects.find((p) => p.path === trimmed && p.id !== project?.id);
		return clash ? `Another project ("${clash.name}") already uses this path.` : "";
	});

	$effect(() => {
		if (open) {
			initial = {
				name: project?.name ?? "",
				path: project?.path ?? "",
				commandsText: (project?.setupCommands ?? []).join("\n"),
				notes: project?.notes ?? "",
			};
			name = initial.name;
			path = initial.path;
			commandsText = initial.commandsText;
			notes = initial.notes;
			pathError = "";
		}
	});

	async function handleBrowse() {
		const selected = await openDialog({ directory: true, multiple: false });
		if (typeof selected === "string") {
			path = selected;
		}
	}

	async function handleSave() {
		pathError = "";
		saving = true;
		try {
			const input = {
				name,
				path,
				setupCommands: commandsText
					.split("\n")
					.map((c) => c.trim())
					.filter((c) => c.length > 0),
				notes,
			};
			const saved = project
				? await updateProject(project.id, input)
				: await addProject(
						input,
						destinationFolder ? { type: "folder", folderId: destinationFolder.id } : null,
					);
			if (destinationFolder) {
				// A folder destination changes the tree *shape* (membership), not
				// just one project's fields — refetch the whole tree rather than
				// replaying it client-side, the same rule Sidebar's drag handlers
				// follow. Force-expand so the new row is visible immediately
				// (components.md, "Add project here").
				appStore.setEntries(await listSidebarEntries());
				await settingsStore.setFolderExpanded(destinationFolder.id, true).catch(() => {
					// The project is already saved; expansion is cosmetic and not
					// something the user could act on from this form's error line.
				});
			} else {
				appStore.upsertProject(saved);
			}
			onClose();
		} catch (e) {
			pathError = errorMessage(e);
		} finally {
			saving = false;
		}
	}
</script>

<Modal
	{open}
	title={project ? "Edit project" : "Add project"}
	variant="form"
	closeOnBackdropClick={!dirty}
	onClose={onClose}
>
	{#snippet children()}
		{#if destinationFolder}
			<p class="destination">Adding to <strong>{destinationFolder.name}</strong></p>
		{/if}
		<Input id="project-name" label="Name" bind:value={name} onEnter={handleSave} />
		<Input
			id="project-path"
			label="Path"
			variant="path"
			bind:value={path}
			onBrowse={handleBrowse}
			error={pathError || undefined}
		/>
		{#if duplicateWarning && !pathError}<p class="warning">{duplicateWarning}</p>{/if}
		<Textarea id="project-commands" label="Setup commands (one per line)" bind:value={commandsText} />
		<Textarea id="project-notes" label="Notes" bind:value={notes} />
	{/snippet}
	{#snippet footer()}
		<Button variant="secondary" onclick={onClose}>Cancel</Button>
		<Button variant="primary" onclick={handleSave} loading={saving}>Save project</Button>
	{/snippet}
</Modal>

<style>
	.warning {
		margin: calc(var(--space-2) * -1) 0 0;
		font-size: var(--text-xs);
		color: var(--color-warning);
	}

	/* components.md v3.7: the destination statement sits outside the form's
	   field rhythm — one line of context, `--space-4` from the Name field.
	   The dialog body's own gap is `--space-6`, so the negative offset below
	   is exactly "24px above, 16px below" rather than a second spacing system. */
	.destination {
		margin: 0 0 calc(var(--space-4) - var(--space-6));
		font-size: var(--text-sm);
		color: var(--color-text-muted);
	}

	.destination strong {
		font-weight: var(--weight-medium);
	}
</style>
