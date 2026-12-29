# Terminal Navigator

A desktop project launcher + multi-pane terminal, built with Tauri (Rust) + SvelteKit. Personal tool: one place to jump to any local project and get a terminal open at its path, instead of typing `cd` and setup commands by hand every time.

Sidebar-driven tabs, Tilix-style split panes, auto-run setup commands per project, and an encrypted local project list unlocked with a master password.

## Features

- **Project sidebar** — folder-grouped, collapsible, searchable list of local projects with git branch shown per pane title
- **Multi-pane terminal** — Tilix-style split panes per project tab, each opening straight into the project's path
- **Find in terminal** — search a pane's output and scrollback with Ctrl+Alt+F, with every match highlighted
- **Type into several panes at once** — Alt+Shift+S links the panes of a tab
- **Know when it is done** — a desktop notification when a long command finishes out of view
- **Encrypted project store** — the project list (paths, setup commands, notes) is encrypted at rest and unlocked with a master password on launch
- **Per-project setup commands** — define commands to auto-run whenever a project's terminal opens, instead of retyping them
- **Themes** — several built-in terminal color themes (App Default, Dracula, Nord, Solarized Dark/Light, GitHub Light) plus a separate light/dark chrome toggle
- **Import/Export** — back up or move your encrypted project list between machines

## Screenshots

| | |
|---|---|
| ![Unlock screen](docs/screenshots/unlock-screen.png) *Encrypted project store, unlocked with a master password* | ![Multi-pane terminal + sidebar](docs/screenshots/multi-pane-sidebar.png) *Multi-pane terminal with the project sidebar* |
| ![Add project](docs/screenshots/add-project.png) *Adding a project with a path and auto-run setup commands* | ![Settings](docs/screenshots/settings.png) *Settings — theme picker and master password* |

## Docs

- [`docs/prd-terminal-navigator.md`](docs/prd-terminal-navigator.md) — product requirements, functional requirements (FR-01–FR-08), scope
- [`docs/backend/architecture.md`](docs/backend/architecture.md) + [`docs/backend/adr/`](docs/backend/adr/) — architecture decisions
- [`docs/design/design.md`](docs/design/design.md) — design system, tokens, component specs
- [`docs/ops/runbook.md`](docs/ops/runbook.md) — build, release, rollback, backup/restore
- [`docs/qa/test-plan.md`](docs/qa/test-plan.md) — test coverage map and manual test charters

## Development

```bash
npm install
npm run tauri dev
```

## Building a release

See [`docs/ops/runbook.md`](docs/ops/runbook.md) §2 for the full build/verify/install process, including a pre-flight test gate and a release-verification checklist that specifically covers launching from a desktop launcher (not just a terminal) — this matters, see the runbook for why.

```bash
npm run tauri build -- --bundles deb
```

## Tests

```bash
cd src-tauri && cargo test   # Rust backend
npx vitest run                # Svelte frontend
npm run check                 # TypeScript / svelte-check
```

## Recommended IDE Setup

[VS Code](https://code.visualstudio.com/) + [Svelte](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer).
