import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/svelte";

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const addProjectMock = vi.fn();
const updateProjectMock = vi.fn();
// v3.7 "Add project here": a folder destination refetches the tree and
// force-expands the folder, both of which go through IPC.
const listSidebarEntriesMock = vi.fn();
const saveSettingsMock = vi.fn();
vi.mock("$lib/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("$lib/api")>();
	return {
		...actual,
		addProject: (...args: unknown[]) => addProjectMock(...args),
		updateProject: (...args: unknown[]) => updateProjectMock(...args),
		listSidebarEntries: (...args: unknown[]) => listSidebarEntriesMock(...args),
		saveSettings: (...args: unknown[]) => saveSettingsMock(...args),
	};
});

import ProjectFormModal from "./ProjectFormModal.svelte";
import { appStore } from "$lib/stores/app.svelte";
import { settingsStore } from "$lib/stores/settings.svelte";
import type { FolderDto, ProjectDto } from "$lib/api";

const existingProject: ProjectDto = {
	id: "proj-1",
	name: "existing-project",
	path: "/home/user/existing-project",
	setupCommands: ["nvm use", "docker-compose up"],
	notes: "some notes",
};

beforeEach(() => {
	addProjectMock.mockReset();
	updateProjectMock.mockReset();
	listSidebarEntriesMock.mockReset();
	saveSettingsMock.mockReset();
	saveSettingsMock.mockResolvedValue(undefined);
	appStore.entries = [];
	settingsStore.folderExpanded = {};
});

describe("ProjectFormModal — add mode", () => {
	it("saves with the entered fields, splitting setup commands one-per-line and trimming blanks", async () => {
		const onClose = vi.fn();
		const saved: ProjectDto = { ...existingProject, id: "new-id", name: "new-project" };
		addProjectMock.mockResolvedValue(saved);

		render(ProjectFormModal, { open: true, onClose });

		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "new-project" } });
		await fireEvent.input(screen.getByLabelText("Path"), { target: { value: "/tmp/new-project" } });
		await fireEvent.input(screen.getByLabelText("Setup commands (one per line)"), {
			target: { value: "nvm use\n\n  \ndocker-compose up\n" },
		});
		await fireEvent.input(screen.getByLabelText("Notes"), { target: { value: "n" } });

		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));

		expect(addProjectMock).toHaveBeenCalledWith(
			{
				name: "new-project",
				path: "/tmp/new-project",
				setupCommands: ["nvm use", "docker-compose up"],
				notes: "n",
			},
			// v3.7: the plain Add Project form sends an explicit null
			// destination — no folder is fixed.
			null,
		);
		expect(updateProjectMock).not.toHaveBeenCalled();
	});

	it("adds the saved project to appStore and closes on success", async () => {
		const onClose = vi.fn();
		const saved: ProjectDto = { ...existingProject, id: "new-id" };
		addProjectMock.mockResolvedValue(saved);

		render(ProjectFormModal, { open: true, onClose });
		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "x" } });
		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));

		expect(appStore.allProjects.map((p) => p.id)).toContain("new-id");
		expect(onClose).toHaveBeenCalledOnce();
	});

	it("shows the backend error and does not close when save fails", async () => {
		const onClose = vi.fn();
		addProjectMock.mockRejectedValue({ kind: "invalid_input", message: "This path doesn't exist." });

		render(ProjectFormModal, { open: true, onClose });
		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));

		expect(await screen.findByText("This path doesn't exist.")).toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
	});

	it("backdrop click closes the modal before any field has been edited (pristine)", async () => {
		const onClose = vi.fn();
		const { container } = render(ProjectFormModal, { open: true, onClose });

		await fireEvent.click(container.querySelector(".backdrop")!);

		expect(onClose).toHaveBeenCalledOnce();
	});

	it("backdrop click does NOT close the modal once a field has been edited (dirty)", async () => {
		const onClose = vi.fn();
		const { container } = render(ProjectFormModal, { open: true, onClose });

		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "something" } });
		await fireEvent.click(container.querySelector(".backdrop")!);

		expect(onClose).not.toHaveBeenCalled();
	});
});

describe("ProjectFormModal — edit mode", () => {
	it("prefills fields from the given project, joining setup commands with newlines", () => {
		render(ProjectFormModal, { open: true, onClose: vi.fn(), project: existingProject });

		expect(screen.getByLabelText("Name")).toHaveValue("existing-project");
		expect(screen.getByLabelText("Path")).toHaveValue("/home/user/existing-project");
		expect(screen.getByLabelText("Setup commands (one per line)")).toHaveValue(
			"nvm use\ndocker-compose up",
		);
		expect(screen.getByLabelText("Notes")).toHaveValue("some notes");
	});

	it("calls updateProject with the project's id, not addProject", async () => {
		const saved = { ...existingProject, name: "renamed" };
		updateProjectMock.mockResolvedValue(saved);

		render(ProjectFormModal, { open: true, onClose: vi.fn(), project: existingProject });
		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "renamed" } });
		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));

		expect(updateProjectMock).toHaveBeenCalledWith(
			"proj-1",
			expect.objectContaining({ name: "renamed" }),
		);
		expect(addProjectMock).not.toHaveBeenCalled();
	});

	it("shows the dialog title 'Edit project'", () => {
		render(ProjectFormModal, { open: true, onClose: vi.fn(), project: existingProject });
		expect(screen.getByText("Edit project")).toBeInTheDocument();
	});
});

describe("ProjectFormModal — duplicate path warning (FR-01 edge case: warn, don't block)", () => {
	it("warns when the entered path matches another existing project", async () => {
		appStore.entries = [{ type: "project", ...existingProject }];
		render(ProjectFormModal, { open: true, onClose: vi.fn() });

		await fireEvent.input(screen.getByLabelText("Path"), {
			target: { value: "/home/user/existing-project" },
		});

		expect(
			await screen.findByText(/Another project \("existing-project"\) already uses this path\./),
		).toBeInTheDocument();
	});

	it("does not warn when editing that same project and leaving its own path unchanged", () => {
		appStore.entries = [{ type: "project", ...existingProject }];
		render(ProjectFormModal, { open: true, onClose: vi.fn(), project: existingProject });

		expect(screen.queryByText(/already uses this path/)).toBeNull();
	});

	it("does not block saving despite the warning", async () => {
		appStore.entries = [{ type: "project", ...existingProject }];
		addProjectMock.mockResolvedValue({ ...existingProject, id: "new-id", name: "dup" });
		render(ProjectFormModal, { open: true, onClose: vi.fn() });

		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "dup" } });
		await fireEvent.input(screen.getByLabelText("Path"), {
			target: { value: "/home/user/existing-project" },
		});
		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));

		expect(addProjectMock).toHaveBeenCalled();
	});
});

// FR-11 "Add project here" (design v3.7): the folder's Menu opens this same
// form with the destination fixed. The folder is stated as one muted line,
// never as a picker, and saving appends the project to that folder rather
// than to the top level.
describe("ProjectFormModal — fixed folder destination (v3.7)", () => {
	const folder: FolderDto = { id: "folder-1", name: "My Folder", members: [] };

	it("states the fixed folder above the Name field", () => {
		render(ProjectFormModal, { open: true, onClose: vi.fn(), destinationFolder: folder });

		expect(screen.getByText(/Adding to/)).toHaveTextContent("Adding to My Folder");
	});

	it("renders no 'Adding to' line and no picker for a plain add", () => {
		render(ProjectFormModal, { open: true, onClose: vi.fn() });

		expect(screen.queryByText(/Adding to/)).toBeNull();
		expect(screen.queryByRole("combobox")).toBeNull();
	});

	it("sends the folder as the add_project destination", async () => {
		addProjectMock.mockResolvedValue({ ...existingProject, id: "new-id" });
		listSidebarEntriesMock.mockResolvedValue([{ type: "folder", ...folder }]);
		render(ProjectFormModal, { open: true, onClose: vi.fn(), destinationFolder: folder });

		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "new-project" } });
		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));

		expect(addProjectMock).toHaveBeenCalledWith(expect.objectContaining({ name: "new-project" }), {
			type: "folder",
			folderId: "folder-1",
		});
	});

	it("refetches the whole tree instead of replaying it client-side, and force-expands the folder", async () => {
		const refreshed = [
			{ type: "folder" as const, ...folder, members: [{ ...existingProject, id: "new-id" }] },
		];
		addProjectMock.mockResolvedValue({ ...existingProject, id: "new-id" });
		listSidebarEntriesMock.mockResolvedValue(refreshed);
		settingsStore.folderExpanded = { "folder-1": false };
		const onClose = vi.fn();
		render(ProjectFormModal, { open: true, onClose, destinationFolder: folder });

		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "new-project" } });
		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));
		// The fixed-destination path awaits two IPCs (add_project, then the tree
		// refetch) plus the force-expand save, so only the close is observable
		// synchronously from the test's side.
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());

		expect(listSidebarEntriesMock).toHaveBeenCalledOnce();
		expect(appStore.entries).toEqual(refreshed);
		expect(settingsStore.isFolderExpanded("folder-1")).toBe(true);
	});

	it("still saves and closes when the force-expand save fails (expansion is cosmetic)", async () => {
		addProjectMock.mockResolvedValue({ ...existingProject, id: "new-id" });
		listSidebarEntriesMock.mockResolvedValue([]);
		saveSettingsMock.mockRejectedValue(new Error("disk full"));
		const onClose = vi.fn();
		render(ProjectFormModal, { open: true, onClose, destinationFolder: folder });

		await fireEvent.input(screen.getByLabelText("Name"), { target: { value: "new-project" } });
		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));
		await waitFor(() => expect(onClose).toHaveBeenCalledOnce());

		expect(screen.queryByText("disk full")).toBeNull();
	});

	it("shows the backend error and does not close when the folder destination is rejected", async () => {
		addProjectMock.mockRejectedValue({ kind: "not_found", message: "That folder no longer exists." });
		const onClose = vi.fn();
		render(ProjectFormModal, { open: true, onClose, destinationFolder: folder });

		await fireEvent.click(screen.getByRole("button", { name: "Save project" }));

		expect(await screen.findByText("That folder no longer exists.")).toBeInTheDocument();
		expect(onClose).not.toHaveBeenCalled();
		expect(listSidebarEntriesMock).not.toHaveBeenCalled();
	});
});
