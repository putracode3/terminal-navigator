# Component Specifications — Terminal Navigator

> Companion to `design.md`. All values below are token references from `tokens.css` — never hardcode a raw hex/px value when implementing these. If a value has no token, stop and propose a token addition rather than inventing one.

---

## Button

**Purpose:** Triggers a single explicit action (add project, save, unlock, confirm/cancel in dialogs).
**Use instead:** For navigation between existing views, prefer a plain link-style control if one exists; Button is for actions, not navigation.

### Anatomy
1. Container — the clickable surface
2. Icon (optional) — leading, `--space-2` gap to label
3. Label — text

### Variants
| Variant | When to use | Key differences |
|---|---|---|
| primary | The single main action of a view/dialog (e.g. "Unlock", "Save project") | bg `--color-primary`, text `--color-on-primary` |
| secondary | Supporting actions (e.g. "Cancel") | bg transparent, border `--color-border-strong`, text `--color-text` |
| ghost | Low-emphasis actions inside dense UI (e.g. toolbar icons, "+ Add" in sidebar) | bg transparent, no border, text `--color-text-muted`, bg turns `--color-surface-elevated` on hover |
| danger | Destructive actions (e.g. "Delete project") | bg transparent, border `--color-danger`, text `--color-danger`; on hover bg `--color-danger-bg-subtle` |

### Sizes
| Size | Height | Padding-x | Font |
|---|---|---|---|
| md (default) | `--control-height-md` (32px) | `--space-3` | `--text-sm` / `--weight-medium` |
| sm | `--control-height-sm` (24px) | `--space-2` | `--text-xs` / `--weight-medium` |
| icon-only | `--control-height-md` (32px, square) | `--space-0` (centered icon) | — |

### States
| State | Visual change |
|---|---|
| default | as specified per variant |
| hover | primary → bg `--color-primary-hover`; secondary/ghost → bg `--color-surface-elevated`; danger → bg `--color-danger-bg-subtle` |
| focus-visible | outline 2px `--color-focus`, offset 2px, `--radius-sm` matched to button radius |
| active (pressed) | primary → bg `--color-primary-active`; others → same as hover, translateY(1px) |
| disabled | opacity 0.4; cursor not-allowed; not focusable; no hover/active transitions |
| loading | label replaced by a small spinner (border-based, uses `--color-on-primary` or `--color-text` depending on variant); button width locked to its resting width to prevent layout shift; not clickable |

### Behavior
- Click fires the action; loading state begins immediately on click if the action is async (e.g. unlocking, saving to the encrypted file), so the user always gets instant feedback (NFR-7 — perceived speed matters as much as actual speed).
- Background/border color transitions use `--duration-fast` with `--ease-out`.

### Accessibility
- Renders as a native `<button>` (or platform equivalent) — never a `<div>` with a click handler.
- Keyboard: `Enter` / `Space` activates.
- `disabled` buttons are removed from tab order; `loading` buttons stay in tab order but ignore activation.
- Icon-only buttons require an accessible label (`aria-label` or platform equivalent).

### Do / Don't
- ✅ Do: use exactly one `primary` button per view/dialog — it is the one action a user should default to.
- ❌ Don't: put the gradient (`--color-accent-gradient`) as a button's solid fill — both of its stops fail text contrast (see design.md §7). Gradient is decorative-only.
- ❌ Don't: use `danger` variant for anything that isn't destructive/irreversible (e.g. don't use it for "Cancel").

---

## Input (text field, incl. Path field variant)

**Purpose:** Single-line text entry — project name, manual path entry, the Migration prompt's legacy password (v3.0 — its only remaining `password`-variant use), setup commands.
**Use instead:** For multi-line content (notes), use Textarea.

### Anatomy
1. Label — above the field, always visible (never placeholder-only)
2. Container — the field itself
3. Leading icon/affix (optional) — e.g. lock icon for password fields
4. Text content
5. Trailing affix (optional) — e.g. "Browse…" button for the Path variant
6. Help/error text — below the field

### Variants
| Variant | When to use | Key differences |
|---|---|---|
| default | Free text (name, commands) | as anatomy above, no affixes |
| path | Project path entry (FR-02) | trailing affix is a `Button` (secondary, sm, label "Browse…") that opens the native OS folder picker and fills the field; field itself stays editable for manual entry |
| password | Legacy password (Migration prompt, v3.0 — was "Master password (unlock screen)"; shown conditionally, at most once per installation) | leading lock icon `--color-text-muted`; text content masked; trailing affix is a ghost icon-button toggling mask/reveal |

### Sizes
| Size | Height | Padding-x | Font |
|---|---|---|---|
| md (default) | `--control-height-md` (32px) | `--space-3` | `--text-sm` |

### States
| State | Visual change |
|---|---|
| default | bg `--color-surface`, border 1px `--color-border-strong`, text `--color-text` |
| hover | border color unchanged; cursor text |
| focus-visible | border 1px `--color-primary`; outer glow `0 0 0 2px` at 20% opacity of `--color-primary` (approximate via a dedicated focus-ring, not `--shadow-glow-primary` which is reserved for the Migration prompt's ambient glow) |
| filled | same as default, distinguished only by content presence — no separate visual treatment needed |
| disabled | opacity 0.5; bg `--color-surface`; cursor not-allowed |
| error | border 1px `--color-danger`; help text area shows the error message in `--color-danger`, `--text-xs` |

### Behavior
- The `path` variant validates on blur: if the typed/selected path does not exist, it immediately enters `error` state with message "This path doesn't exist" (FR-02 acceptance criteria).
- The `password` variant submits on `Enter` (equivalent to clicking the Migration prompt's primary "Migrate" button, v3.0 — was "Unlock").

### Accessibility
- Label is a real `<label>` (or platform equivalent) programmatically associated with the field — never a floating text block.
- Error text is associated via `aria-describedby` (or platform equivalent) and announced when it appears.
- Password reveal toggle has an accessible label that changes with state ("Show password" / "Hide password").

### Do / Don't
- ✅ Do: keep the label visible at all times — this app stores sensitive data, and placeholder-only labels that disappear on focus create ambiguity users can't afford here.
- ❌ Don't: validate the `path` field on every keystroke — validate on blur/submit only, so the user isn't shown an error while still mid-typing (matches FR-02: validate before save, not while typing).

---

## Textarea (Notes)

**Purpose:** Multi-line free text — per-project notes (FR-05), setup command lists when more than one command.
**Use instead:** Single-line values (name, single path) use Input.

### Anatomy
1. Label
2. Container — resizable text area
3. Autosave status text — below the field (e.g. "Saved" / "Saving…")

**v3.0:** previously had a third anatomy item, a `Security Badge` pinned top-right communicating "these notes are encrypted at rest" — removed along with the component (ADR-0014; design.md Principle 3's retirement). Not replaced; there is no longer a differential protection claim to make about this field versus any other.

### Variants
| Variant | When to use |
|---|---|
| default | Standard notes editing |

### Sizes
| Size | Min-height | Padding | Font |
|---|---|---|---|
| md (default) | 6 lines (~`--space-16` × 2.5) | `--space-3` | `--text-sm` / `--font-family-sans`; use `--font-family-mono` only if the note content is a command snippet the user explicitly formats as code |

### States
| State | Visual change |
|---|---|
| default | bg `--color-surface`, border 1px `--color-border-strong`, text `--color-text` |
| focus-visible | border 1px `--color-primary`, same focus ring as Input |
| saving | autosave status text reads "Saving…" in `--color-text-muted` |
| saved | autosave status text reads "Saved" in `--color-text-muted`, fades out after 2s |
| disabled | opacity 0.5, cursor not-allowed (defined for completeness; not currently triggered by any app state as of v3.0 — its original trigger, the pre-ADR-0014 locked/unlocking state, no longer exists) |

### Behavior
- Autosaves on blur and on a debounce (~1s of inactivity) — never requires an explicit "Save" click for notes, since FR-05 treats notes as always-persisted state, not a form to submit.
- Vertically resizable by the user (drag handle at bottom-right corner); horizontal resize disabled (container width follows its parent panel).

### Accessibility
- Real `<textarea>` (or platform equivalent), labelled.
- Autosave status changes are polite live-region announcements, not assertive interruptions.

### Do / Don't
- ❌ Don't: add a manual "Save" button — it contradicts the autosave behavior and creates ambiguity about whether unsaved changes exist.

---

## Sidebar Project List Item

**Purpose:** Represents one saved project in the sidebar list — the sole entry point for opening, switching, closing, and dragging its terminal session(s) (FR-08 v1.4: there is no tab bar; the sidebar does everything a tab bar used to). Also the entry point into editing a project (FR-01). May render at the sidebar's top level or nested one level inside a `Sidebar Folder` (FR-11, v1.8) — its own anatomy, states, and behavior are identical either way; only its list position/indentation changes.

### Anatomy
1. Container — full-width row
2. Project name — `--text-sm` / `--weight-medium`
   - **Search match highlight (v3.14):** while the Title Bar search has a query, every case-insensitive occurrence of it in the name renders as a `<mark>` — `--color-primary-bg-subtle` wash, `--weight-semibold`, `--radius-sm`, text colour inherited. The weight change keeps the match from being colour-only. Matching uses the same rule as the list filter (`splitMatches` in `src/lib/project-filter.ts`: trimmed, case-insensitive substring); the row's `aria-label` is unchanged. Only the name is highlighted — the path never is, and session sub-items are untouched.
3. Path (focus reveal only, not part of the row's resting layout) — shown in a small floating tooltip anchored below the name via CSS `:focus-visible` on the row (v1.5 change, see States): reveals on genuine keyboard Tab-navigation only, not mouse hover, a plain left-click, or the autofocus that lands on the context/overflow menu's first item when it opens — all of those used to trip it via `:focus-within`, which matches on any descendant focus regardless of input method. `--text-xs` / `--font-family-mono`, full path (untruncated; wraps if it doesn't fit rather than truncating, since the tooltip isn't width-constrained like the row). Text color signals path validity: `--color-text` when valid, `--color-text-muted` when invalid (de-emphasized, not alarmed — `--color-danger` is reserved for the inline error message only, see States). Tooltip uses `--z-tooltip`.
   - **Git status (v3.34, FR-25):** after the name, right-aligned: the branch in `--text-xs` `--color-text-muted`, followed by `*` (`--weight-semibold`, `--color-text`) while there are uncommitted changes, the notation of common shell prompts. Nothing without a branch. A long name takes the space first; the branch keeps at least `--space-12` and at most half the row, ends in "…", and is complete in the tooltip ("main (uncommitted changes)"). The row's `aria-label` gains "branch main, uncommitted changes". `*` shows only for projects with an open terminal, or all while the "Git changes" filter is on (ADR-0016). Lowest contrast 4.54:1 (muted, active row, dark).
4. Inline close button (trailing, before the overflow menu; **only in the exactly-1-session mode**, appears on hover/focus) — "✕", closes that one session. Added v2.4: closing a lone session previously required opening the ⋮ Menu, two steps behind a hidden surface for the most common action on an open project, while `grouped` mode had a one-click ✕ on every `Sidebar Session Sub-item`. Deliberately absent in the 0-session mode (nothing to close) and in `grouped` mode ("close" is ambiguous there — which session? — and each sub-item already carries its own). The Menu's "Close terminal" item stays as-is: same action, two entry points, exactly like `Sidebar Folder`'s chevron-vs-header-body toggle.
5. Overflow menu button (trailing, appears on hover/focus) — opens the Menu component (anchored variant)
6. Session count (implicit, not rendered as its own element) — determines the row's behavior mode below; when it's 2+, a list of `Sidebar Session Sub-item`s renders directly beneath this row, indented, as part of the same list flow (no wrapping box/border — see that component's spec)

**v1.5 — status dot removed:** the leading "has 1+ open sessions" dot was dropped as redundant with the left-edge `open`/`active` bar (see States) — that bar already tells the same "is anything running here, and is it the one on screen" story for the 0/1-session modes, and `grouped` mode makes it visually obvious via the rendered `Sidebar Session Sub-item` list beneath the row. `--color-security` remains reserved for encryption/trust signals elsewhere (badge, sync status text) — see design.md.

### Variants
| Variant | When to use |
|---|---|
| default | Path exists and is valid |
| invalid | Path no longer exists on disk (edge case from FR-01) |

### Sizes
| Size | Height | Padding |
|---|---|---|
| default | auto (single text line + `--space-2` vertical padding — the path no longer occupies a permanent second line, see Anatomy) | `--space-3` horizontal |

### States
| State | Visual change |
|---|---|
| default (no open session) | bg transparent |
| hover / focus-visible | bg `--color-surface-elevated`; overflow menu button becomes visible (only in the 0/1-session modes — see Behavior); focus-visible additionally gets outline 2px `--color-focus`, offset -2px (inset, since the row is full-width) and reveals the path tooltip (`--z-tooltip`) — hover and mouse-triggered focus no longer do (v1.5 change, see Anatomy) |
| open (exactly 1 session open, and it is not the currently active tab) | left edge gets a `--border-width-sm` `--color-border-strong` bar — a quiet hint that left-clicking here will *switch*, not open a duplicate; bg `--color-primary-bg-subtle` (v3.5 — see the active tint note below) |
| active (exactly 1 session open, and it is the currently active tab) | left edge gets a `--border-width-md` `--color-primary` bar (supersedes the `open` bar); bg `--color-primary-bg-subtle` layered over `--color-surface-elevated` (v3.5 — stronger than an open row's tint, still distinguishable from it) |
| grouped (2+ sessions open) | no left-edge bar of its own (an individual sub-item carries `active` instead — see Sidebar Session Sub-item); row loses hover/pointer affordances that imply direct clickability, since it no longer performs a switch action itself; bg `--color-primary-bg-subtle` (v3.5) |
| invalid | path tooltip text `--color-text-muted` (see Anatomy); row remains clickable but clicking shows an inline message instead of opening a tab |

**v3.5 — active tint:** every row with at least one open session (`open`/`active`/`grouped` alike) carries a translucent `--color-primary-bg-subtle` wash, so running projects stay findable at a glance while the sidebar shows everything — not only while the active-only filter is on. It reuses the existing alpha-based token (no new token, no raw value); hover keeps the wash by layering it over `--color-surface-elevated`, and the `active` row's own elevated fill sits under the same wash. **Invalid-path rows deliberately skip the wash** — in light mode the inline "path no longer exists" message (`--color-danger`, `--text-xs`) only holds 3.82–3.97:1 on the tint versus 4.95:1 on the plain surface, so invalid rows keep transparent-at-rest / elevated-on-hover-or-active. This is a project-scope signal, deliberately separate from the tab-scope `active` bar.

### Behavior — three modes by session count (FR-08 v1.4)
This component's interactivity depends entirely on how many tabs are currently open for it. The transition between modes is automatic (recomputed from `terminalStore.tabs` on every change) — there is no manual expand/collapse the user has to operate.

**0 open sessions:**
- Left-click opens a new tab for this project (FR-08/FR-03).
- Draggable: dragging this row onto a pane spawns a *fresh* session directly at the drop position (Split Pane Container's Drop zones) — there is no existing session to reuse, so this is the one drag case that results in a new PTY rather than moving one.
- Right-click / "⋮" Menu: "Open in new tab", Edit, Delete. No "Close terminal" (nothing open to close).

**Exactly 1 open session:**
- Left-click switches to (activates) that tab.
- Draggable: dragging this row moves that exact session (reused, not respawned) into the drop target.
- Right-click / "⋮" Menu: "Open in new tab" (adds a second — this is what flips the row into `grouped` mode), "Close terminal" (closes the one open session), Edit, Delete.

**2+ open sessions ("grouped"):**
- The row itself becomes non-interactive for switching: left-click does nothing (it no longer has one single tab to switch to), and it is **not draggable** (ambiguous — which of its sessions would be dragged?). It still renders normally otherwise (name, path) — it now reads as a group label for the `Sidebar Session Sub-item` list beneath it.
- Right-click / "⋮" Menu still works, still project-scoped: "Open in new tab" (adds another session to the group), Edit, Delete. No "Close terminal" here — with 2+ sessions, closing is unambiguous only per sub-item (see that component).
- Switching, closing, and dragging all move down to the individual `Sidebar Session Sub-item`s.

### Accessibility
- Row is a single focusable, actionable element (`role="button"` or native list-item button) in the 0/1-session modes; in `grouped` mode it is still focusable (for its Menu) but is not a button performing a switch action — its accessible role/behavior should reflect that it's inert for activation purposes (e.g. it can remain a heading-like static element with just its Menu control focusable within it).
- The full path is always available to assistive tech via an `aria-label`/`aria-describedby` on the row (e.g. `"${name}, ${path}"`), independent of the focus-visible tooltip — a screen reader user should never need to trigger a focus state to learn the path. The visual tooltip itself is `aria-hidden` (it would otherwise duplicate that announcement).
- Path validity (`valid`/`invalid`) is conveyed by both the tooltip text color and the inline error message shown on click, never by color alone.
- The `open`/`active` left-edge bars are a supplementary hint, not the only signal of that state.
- Drag has no keyboard equivalent — acceptable only because every outcome it can produce (spawn-into-split, move-into-split) is also reachable via `Split Pane Container`'s existing toolbar split buttons once a tab is already active, same rule as the original drag-to-split pattern.

### Do / Don't
- ✅ Do: reveal the path only on genuine keyboard focus (`:focus-visible`, not `:focus-within`), anchored near the row, not inline in the resting layout — keeps the row visually calm at rest (design.md Principle 1); the full, untruncated path is fine to show there since the tooltip isn't width-constrained like the row itself. Not on mouse hover, left-click, or right-click (v1.5 change) — the overflow menu button and background highlight remain hover-revealed, just not the path tooltip.
- ✅ Do: recompute the session-count mode reactively — a row must flip from `open`/`active` to `grouped` the instant a second session opens (e.g. via Menu → "Open in new tab"), not on next render/reload.
- ❌ Don't: use `--color-danger` for path invalidity anymore — de-emphasize with `--color-text-muted` instead, and reserve `--color-danger` for the inline "path no longer exists" error message only (v1.4 change — see States).
- ❌ Don't: reuse the `open`/`active` left-edge bar treatment for anything else — they must stay visually distinct from both the status dot and the invalid-path signal.
- ❌ Don't: let the status dot (project-scope: has an open session) and the left-edge bar (tab-scope: open/active) collapse into one signal — a project can have an open session (dot lit) while a *different* project's tab is the one currently active (no bar on this row) — they answer different questions and must stay two separate visual channels.
- ❌ Don't: make the `grouped` parent row draggable "just in case" — an ambiguous drag source is worse than no drag source; the sub-items exist precisely to remove that ambiguity.

---

## Sidebar Session Sub-item

**Purpose:** Represents exactly one open terminal session, shown only beneath a `Sidebar Project List Item` that currently has 2+ sessions open (FR-08 v1.4). This is where switching, closing, and dragging move to once a single row can no longer unambiguously represent "the" session.
**Use instead:** For a project with 0 or 1 sessions, there is no sub-item list at all — the parent row alone handles everything (see its Behavior section). Never render a single sub-item on its own.

### Anatomy
1. Container — indented row, nested directly under its parent `Sidebar Project List Item` in the same list (no wrapping box). **v3.23 tree guide line:** the list of sub-items carries one `--border-width-sm` `--color-border-strong` line down its left edge (`margin-left: --space-4`), marking the sessions as one group. Each sub-item (and each folder member row) also draws a **branch**: a `--space-2` × `--border-width-sm` `--color-border-strong` horizontal tick from that line to the row at its vertical centre, starting `--border-width-md` in so it never covers the `active` bar. The sub-item itself has no margin of its own; its `active` bar sits on that line. A `Sidebar Folder`'s member list carries the identical line.
2. Status dot (leading, small) — reuses the same running/ready/error semantics the removed Tab component used to show (aggregate status of that tab's pane tree)
3. Label — `"Session {n}"`, `n` numbered by creation order (1-indexed, stable per tab — closing "Session 1" does not renumber "Session 2")
4. Close button (trailing, appears on hover/focus) — small `✕`

### Sizes
| Size | Height | Padding |
|---|---|---|
| default | `--control-height-sm` (24px) | `--space-3` horizontal, plus `--space-4` additional left indent under the parent's own padding |

### States
| State | Visual change |
|---|---|
| default | text `--color-text-muted`, `--text-xs` |
| hover | bg `--color-surface-elevated`; close button becomes visible |
| focus-visible | outline 2px `--color-focus`, offset -2px |
| active (this is the currently active tab) | text `--color-text`; left edge gets a `--border-width-md` `--color-primary` bar (identical treatment to the parent row's own `active` state, just narrower in scope — now it's this one line, not the whole project row) |
| dragging | opacity 0.4 while a drag is in progress, matching the removed Tab component's own `dragging` state — this component inherits that exact treatment since it inherits the responsibility |
| status: running | status dot pulses `--color-primary`, `--duration-slow` cycle, respects `prefers-reduced-motion` |
| status: error | status dot `--color-danger` |

### Behavior
- Click switches to (activates) this specific tab.
- Draggable: dragging this sub-item moves its exact session (reused, not respawned) into the drop target — same mechanics as dragging a 1-session parent row.
- Close button closes exactly this session, nothing else. If this was the second-to-last session for the project (i.e. one remains after closing), the parent row and its one remaining session collapse back to the 1-session mode automatically — the sub-item list disappears and the parent row resumes being directly clickable/draggable.

### Accessibility
- Each sub-item is independently focusable and keyboard-activatable (`Enter`/`Space` switches to it), consistent with the parent row's own pattern.
- Close button has an accessible label (`"Close Session {n}"`).

### Do / Don't
- ✅ Do: keep sub-item numbering stable — renumbering on every close would make "Session 2" refer to a different actual terminal moments after the user memorized it.
- ❌ Don't: give sub-items their own Menu/right-click — a single Close button is the only action they need; anything project-level (Edit, Delete, Open in new tab) stays on the parent row, which remains reachable even while sub-items are showing.

---

## Sidebar Folder (FR-11, v1.8)

**Purpose:** A user-organized, flat (non-nesting) container for grouping related `Sidebar Project List Item`s in the sidebar, created and managed by drag-and-drop. Deliberately distinct from — and composable with — the automatic **"grouped (2+ sessions open)"** display mode described in `Sidebar Project List Item`'s States: that mode is about *session count* on one project; a Folder is about *user-chosen categorization* across many projects. A project can be inside a Folder and independently be in its own session-count "grouped" mode at the same time — the two nest (see Anatomy), never conflict.

**v3.7 scope note:** folder *creation*, membership *movement*, and *reordering* remain drag-only. One non-drag entry point was added — "Add project here" in the folder's own Menu — because creating a project directly into a folder is something drag can never express (there is no project row to drag yet).

### Anatomy
1. Header row — full-width, same row rhythm as `Sidebar Project List Item` (`--space-2` vertical / `--space-3` horizontal padding)
2. Expand/collapse chevron (leading) — "▾" expanded, "▸" collapsed, small icon-only control, same glyph-as-text convention as this app's other icons (✕, ⋮, ☰)
3. Folder name — `--text-sm` / `--weight-medium`; becomes an inline editable text field in the `renaming` state (see States)
4. Member count (trailing, muted) — e.g. "(3)", `--text-xs` / `--color-text-muted` — the one piece of wayfinding available while collapsed, since collapsing hides the member list entirely
5. Overflow menu button (trailing, after the member count, appears on hover/focus — v3.7) — "⋮", the same glyph and reveal convention as `Sidebar Project List Item`'s own trailing controls. Opens the Menu (anchored) with "Add project here" and "Rename". Ordered *after* the count so the count stays adjacent to the name it counts
6. Member list (below the header, rendered only while expanded) — an ordered list of `Sidebar Project List Item`s, each keeping its own existing anatomy/behavior completely unchanged (including still rendering its own `Sidebar Session Sub-item` list beneath it if it has 2+ open sessions — now nested one level deeper), indented under the folder header the same way a `Sidebar Session Sub-item` is indented under its parent project row today (no wrapping box/border — same flat-list convention, just one more indent level)

### Variants
| Variant | When to use |
|---|---|
| expanded | Default; shows the member list |
| collapsed | User has toggled the chevron; persists across restarts per folder (unencrypted preferences store — same mechanism FR-13's sidebar-position/theme prefs already use, per ADR-0011; the exact per-folder key shape is backend-implementer's concern) |

### Sizes
| Size | Height | Padding |
|---|---|---|
| default | auto (single text line + `--space-2` vertical padding — identical rhythm to `Sidebar Project List Item`) | `--space-3` horizontal |

### States
| State | Visual change |
|---|---|
| default | bg transparent |
| hover / focus-visible | bg `--color-surface-elevated`; focus-visible additionally gets outline 2px `--color-focus`, offset -2px (inset) |
| renaming | Folder name text is replaced by an inline text input, pre-filled with the current name and selected, `--border-width-sm` `--color-primary` border (same edit-affordance treatment as `Input`'s focus state) |
| drop target — reorder band (top/bottom ~25% of the header's height) | thin `--border-width-md` `--color-primary` horizontal line at the row's top or bottom edge, whichever band is hovered |
| drop target — merge band (middle ~50% of the header's height) | full header bg `--color-primary-bg-subtle`, `--border-width-md` `--color-primary` border around the whole header — **identical treatment to `Split Pane Container`'s drop-zone overlay**, reused deliberately rather than invented fresh (see Do/Don't) |
| invalid drop target | no overlay at all, "not-allowed" cursor — applies whenever the drag source is a `grouped`-mode `Sidebar Project List Item`, a `Sidebar Session Sub-item`, or another Folder header being dropped on the merge band of anything (see Behavior) |

### Behavior

**Creation:** Dragging a `Sidebar Project List Item` in its 0- or 1-session mode onto the **merge band** of another top-level project row (also 0/1-session, also not already in a folder) creates a new Folder containing both. The new folder is named after the **target** row — the one the cursor released onto (e.g. dragging "frontend-app" onto "backend-api" creates a folder named "backend-api" containing both). This is a deliberate, arbitrary-but-consistent default — the row that "stays put" under the cursor becomes the anchor name — flagged here as a judgment call, not a PRD-specified detail; revisit if a different default (e.g. always "New Folder") reads better in practice.

**Joining an existing folder:** Dragging a project row onto the merge band of **any** project row that already belongs to a folder, or onto a Folder header's merge band directly, adds the dragged project to that same folder — inserted immediately after the row it was dropped onto, or appended to the end if dropped on the folder header itself. This never creates a second, nested folder (folders are flat-only, ADR-0011) — it always resolves to "join this existing folder."

**Reordering:** Dropping on the **reorder band** (top or bottom ~25%) of any row — a project row or a Folder header — inserts the dragged item at that position instead of merging, within whichever list the target row lives in (top-level, or inside a specific folder). A Folder header is itself draggable for reordering its own top-level position among other folders/ungrouped projects this way, but is never a drag-to-split source and can never be dropped onto another row's merge band (a folder cannot join or be nested inside another folder).

**Moving out to top level:** Dragging a project row that's currently inside a folder onto empty list space below the last row, or a dedicated top-level "ungrouped" drop target at the top of the list, moves it back to top level (no longer any folder's member).

**Auto-delete when empty:** The instant a folder's member list reaches zero (its last project dragged out, or deleted via FR-01), the Folder header disappears from the list immediately — no confirmation, no visible empty state, since an empty folder cannot exist even momentarily in the underlying data model (ADR-0011).

**Folder Menu (v3.7):** right-clicking anywhere on the folder header opens the **context** variant of `Menu` at the cursor, and the trailing ⋮ button opens the **anchored** variant with an identical item list — exactly two items: **"Add project here"**, then **"Rename"**. No destructive item (a folder is deleted by emptying it, never by a command) and no "New folder" item (folders are only ever created by dragging, see Creation above), so the list stays at two. Both triggers announce their own state: the ⋮ carries `aria-expanded`, and the header is focused (programmatically, `tabindex="-1"`) before the context menu opens so that Menu's `Escape` rule has somewhere real to return focus to — see Accessibility.

v2.4 justified right-click-renames-directly with "a folder header has exactly one such action and a one-item menu is ceremony." That was true while rename was the only menu-worthy action; it stopped being true the moment a second one existed. The Menu component's own hard rule — anchored and context variants must offer identical items, which is what keeps the context variant keyboard-reachable at all — cannot be satisfied by a header with no anchored trigger. The ⋮ button is therefore not extra chrome added next to a menu: it is the price of the second action.

**Rename:** chosen from the Menu, or by pressing `F2` on the header (the unchanged keyboard shortcut, kept as the fast path). `Enter` or blur commits the new name; `Escape` cancels, reverting to the previous name; committing an empty/whitespace-only name also reverts rather than saving a blank label. Right-clicking *while already renaming* is left alone so the text field keeps the webview's native cut/copy/paste menu — and the Menu is not summoned at all in that state.

**Add project here (v3.7):** opens the existing Add/Edit Project modal in **Add** mode with this folder fixed as the destination; the only visual difference is one muted line above the Name field reading "Adding to {folder name}" (`--text-sm`/`--color-text-muted` — see Add/Edit Project form below). On save the project is **appended to the end** of this folder's member list — the exact position a drop on the folder header itself produces (see Joining an existing folder) — and the folder is force-expanded so the new row is visible immediately. There is no folder picker in the form: choosing a *different* destination means closing and dragging, because moving projects between folders stays drag-only. Available only while the real tree is showing; in a filtered view (search or active-only) folders are not rendered at all, so neither menu variant can be summoned — consistent with the existing rule that reorder/merge/drop targets are disabled while filtering.

**Order of the two items:** "Add project here" first, "Rename" second — additive before mutating, the same ordering `Sidebar Project List Item`'s Menu applies to its own additive ("Open in new tab") and mutating ("Edit", "Delete") items.

**Expand/collapse:** Clicking the chevron, **the folder name**, or any other part of the header body toggles `expanded`/`collapsed` (v2.4: the name is no longer carved out as a separate left-click target, since rename moved to right-click — the whole header row now does one consistent thing on left-click). State persists per-folder across restarts.

### Accessibility
- The header exposes three actions without any being reachable only by accident: left-click/`Enter` anywhere on the header body toggles collapse (v2.4), while rename and "Add project here" both live in the folder's Menu. **Every menu action is keyboard-reachable** through the trailing ⋮ button — a normal focusable, keyboard-activatable button per `Menu`'s anchored variant — which is what satisfies that component's parity rule; the context (right-click) variant is a mouse accelerator for the identical list, never the only way in. Before v3.7 the folder had no anchored trigger at all, so its single action survived on `F2` alone.
- `F2` on the header remains the direct rename shortcut (OS convention in file managers and IDE trees, and it cannot collide with the header's own collapse toggle). The name element keeps a hint, now `title="Right-click for folder actions"` — the gesture is discoverable, and it no longer promises a rename it may not perform.
- Focus returns to the header when the Menu closes on `Escape` (Menu's own rule), and to the ⋮ button when it was opened from there. For the context variant this requires the header to be focusable on purpose: it carries `tabindex="-1"` — programmatic-only, never in the Tab order (its toggle and ⋮ own that) — and focuses itself on `contextmenu`, because otherwise the pre-open focus is `<body>` and `Escape` restores focus nowhere.
- Member count is available to assistive tech via the header's accessible name (e.g. `aria-label="My Folder, 3 projects, collapsed"`), not conveyed by the visible "(3)" text alone.
- ⚠️ TBD: drag has no keyboard equivalent, consistent with every other drag interaction in this app — but every drag-only outcome here (create folder, join folder, reorder, move out) needs a non-drag equivalent (e.g. Menu actions "Move to folder…" / "Remove from folder") before this ships, since the PRD's acceptance criteria describe only the drag path. Flagged for resolution during backend-implementer/design-implementer's pass, not silently dropped. **v3.7 partial progress:** "Add project here" makes one folder population path non-drag (create a new project straight into this folder), but it does not answer any of the four outcomes above — moving an *existing* project into or out of a folder is still drag-only, and that is the gap this note is about.

### Do / Don't
- ✅ Do: reuse `Split Pane Container`'s exact drop-zone token pairing (`--color-primary-bg-subtle` fill + `--color-primary` border) for the merge band — one visual vocabulary for "you're about to combine into this" app-wide, not a second one invented for the sidebar.
- ✅ Do (v3.7): keep the folder Menu at exactly two items — "Add project here" then "Rename" — and keep the anchored ⋮ and the right-click context variant serving the *same* list. The moment one variant has an item the other lacks, the folder's right-click-only actions become mouse-only again.
- ❌ Don't (v3.7): add a destination picker to the Add Project form for "Add project here". The folder is the context the user right-clicked; a picker would turn a two-click action into a form with a destination field and duplicate drag-and-drop inside a modal. Change of destination stays a drag, deliberately.
- ❌ Don't (v3.7): offer "Delete folder" in the Menu. Folders have no delete command by design (auto-delete when empty, see Behavior) — a menu item would invent a second, contradictory lifecycle.
- ✅ Do: distinguish reorder vs. merge by **geometry** (thin line vs. full-row fill), not color — both use the same `--color-primary` family, satisfying the "never convey state by color alone" accessibility rule for free (design.md §7).
- ✅ Do: keep a `Sidebar Project List Item` inside a folder fully unchanged in its own anatomy/behavior/states — a folder is purely a list-position/grouping concept; it never wraps or restyles the project row itself.
- ❌ Don't: make a `grouped`-mode (2+ open sessions) `Sidebar Project List Item` a folder drag source. It's already not a drag-to-split source for ambiguity reasons (that component's Behavior); this spec deliberately keeps "not draggable once grouped" a single uniform rule rather than making draggability conditional on which gesture is intended. Known limitation, accepted: the user must reduce a project to 0/1 open sessions before it can join or create a folder — one simple rule beats two purpose-conditional ones (design.md Principle 1); revisit only if this friction is actually felt in practice.
- ❌ Don't: show any drop-zone overlay on a `Sidebar Session Sub-item` — folders group projects, not individual sessions; sub-items are never folder drop targets, merge or reorder.
- ❌ Don't: invent a fourth drop geometry or a color-only reorder/merge distinction — the three-band split (top/middle/bottom) is the whole rule, the same discipline `Split Pane Container`'s Drop zones already applies by explicitly rejecting a fifth center zone.

---

## Menu (overflow + context)

**Purpose:** A small floating list of actionable items for one target (e.g. a Sidebar Project List Item, or a Sidebar Folder header — v3.7). This app has no separate "context menu vs. dropdown" visual language — an anchored trigger (click a button) and a context trigger (right-click the target) summon the exact same menu.
**Use instead:** For app-wide navigation, use plain links/buttons, not a Menu. For a single primary action, use a Button — Menu is for a *choice* between actions.

**Checkable items (v3.18):** an item may carry `checked` (true/false) to become an option — it renders with `role="menuitemcheckbox"` and `aria-checked`, and a leading fixed-width gutter holding a ✓ (`--color-primary`, `--weight-semibold`) when checked, so labels align either way. An item may also set `keepOpen` to leave the menu open after selecting, for toggling several options in one visit (Escape and outside click still close it). Arrow-key navigation covers both roles. Used by the Title Bar filter menu; plain action menus are unchanged.

### Anatomy
1. Container — floating panel
2. Menu item(s) — one row per action; optionally `danger`-styled for destructive actions (e.g. Delete)

### Variants
| Variant | Trigger | Positioning |
|---|---|---|
| anchored | Click on a dedicated trigger button (e.g. Sidebar Project List Item's "⋮") | Below and right-aligned to the trigger |
| context | Right-click anywhere on the target row | At the cursor position, clamped so the menu never renders off-screen |

Both variants render **identical content** for the same target and share every state/behavior below — only how they're summoned and positioned differs. This is a hard rule, not a coincidence of the current item list — see Do/Don't.

### Sizes
| Size | Min-width | Padding |
|---|---|---|
| default | `--menu-min-width` (128px) | `--space-1` |

### States
| State | Visual change |
|---|---|
| closed | not rendered |
| open | bg `--color-surface-elevated`, border `--border-width-sm` `--color-border`, `--radius-md`, `--shadow-md` |
| open, glass enabled (FR-14, v2.0) | as `open`, but bg `--color-menu-glass` + `backdrop-filter: blur(var(--glass-blur))` + a 1px top rim in `--glass-edge`. The menu's alpha range (`1.00 → 0.80`) is deliberately tighter than the Modal's (`1.00 → 0.40`) — a Menu floats directly over live terminal output with no `--color-backdrop` beneath it to damp bright content (design.md §4.6). Counter-intuitively the menu still reads as *more* see-through at its floor (143/765 vs the modal's 130/765), precisely because the modal's backdrop mutes what shows through — do not "fix" this by equalising the two ranges. Not emitted at all when `--glass-intensity` is 0 |
| item default | text `--color-text`, `--text-sm` |
| item hover / focus-visible | bg `--color-surface` |
| item danger | text `--color-danger` (e.g. Delete) |

### Behavior
- Opens on click (anchored) or right-click (context, which also suppresses the browser's native right-click menu on the target). Only one Menu is ever open anywhere in the app — opening a second closes the first, including switching which row's context menu is showing if the user right-clicks a different row.
- Closes on: selecting an item, clicking outside, pressing `Escape`, or its target scrolling out of view.
- Selecting an item both performs the action and closes the menu — there is no multi-select or "stay open" mode.
- The item list may depend on the target's own state (e.g. Sidebar Project List Item's Menu shows "Close terminal" only when it has exactly one open session) — that's expected and does not violate the anchored/context parity rule below, which is about both variants agreeing with *each other* at a given moment, not about the list being frozen over time.

### Accessibility
- `role="menu"` on the container, `role="menuitem"` on each item; opening moves focus to the first item.
- `ArrowDown`/`ArrowUp` moves focus between items (wrapping at the ends); `Enter`/`Space` activates the focused item.
- `Escape` closes the menu and returns focus to whatever had focus before it opened (the "⋮" button for anchored; the row itself for context). A context target is therefore focused **before** the menu opens — where it isn't otherwise focusable it gets a programmatic-only `tabindex="-1"` (`Sidebar Folder` header, `grouped` `Sidebar Project List Item`) — and an anchored trigger focuses itself explicitly rather than relying on the webview's mousedown default, which is not guaranteed on every WebKit build. Without that, `document.activeElement` is `<body>` at open time and `Escape` returns focus to nowhere.
- The **context** variant is reachable without a mouse *indirectly*: because its item list is identical to the anchored variant's (see Behavior/Do-Don't), and the anchored trigger is a normal focusable, keyboard-activatable button, every action the context menu offers remains reachable by keyboard. This project does not implement a dedicated `Shift+F10`/menu-key handler, because it would be redundant with the always-present "⋮" button, not because a right-click-only action exists anywhere. **v3.7:** this argument had a hole for one target — the `Sidebar Folder` header carried a right-click action (rename) with no anchored trigger at all, surviving on `F2` alone; adding a second folder action forced the ⋮ into existence, and the rule now holds for every Menu target without exception.

### Do / Don't
- ✅ Do: keep the anchored and context variants' item lists identical for the same target — this is what makes the keyboard-accessibility argument above true. Adding an item to one without the other quietly breaks it.
- ❌ Don't: reuse `--color-surface-elevated-glass` (the Modal's token) on a Menu because both surfaces are `--ink-850` at rest — the two tokens exist precisely because their safe alpha ranges differ 3× (modal reaches 0.40, menu stops at 0.80), and swapping them puts muted text below AA over bright terminal output at high intensity.
- ❌ Don't: nest a Menu inside a Menu, or open a Menu from within a Modal's own action (not a pattern this app uses anywhere — if a future feature seems to need it, that's a new pattern to design, not an extension of this one).

---

## Tab (terminal tab bar) — REMOVED in v1.4

**This component no longer exists.** FR-08 v1.4 removed the horizontal tab-bar widget entirely; the sidebar now owns everything this component used to do (open, switch, close, drag-to-split — see `Sidebar Project List Item` and `Sidebar Session Sub-item`). This section is kept as a stub, not deleted outright, so a search for "Tab" in this document finds an explanation instead of silence — see design.md's changelog (v1.3) for why it existed in the first place.

**Consequence for the signature gradient element:** the active-tab underline was one of the gradient's two exclusive homes (design.md Principle 2). With this component gone, the gradient (`--color-accent-gradient`) now appears in exactly **one** place app-wide: the Migration prompt's ambient glow (v3.0 — was "the unlock screen's," see design.md Principle 2's v3.0 re-examination for why it moved there and stayed). Sidebar Project List Item's and Sidebar Session Sub-item's `active` states use a **solid** `--color-primary` bar, not the gradient — deliberately not "promoted" to the gradient's old role, to avoid forcing a two-stop diagonal gradient onto a 2px-wide vertical bar where it would barely read as a gradient at all (see those components' States tables). design.md §2/§3/§4.1 are updated accordingly in this same change-set.

---

## Split Pane Container

**Purpose:** Holds one or more terminal instances for the currently active tab, arranged in a resizable horizontal/vertical grid (FR-08). Fills the entire main content area — with the tab bar removed in v1.4, there is no chrome above it.

### Anatomy
1. Grid container
2. Pane(s) — each wraps exactly one terminal instance (rendered by the `xterm.js` component, out of design-system scope beyond its container)
3. Divider(s) — draggable resize handles between sibling panes
4. Pane header — **always present** (changed in v1.4; used to appear only when 2+ panes existed). Shows the pane's working directory (mono, truncated) and a small close-pane button. This is now the *only* remaining "which project/session am I looking at" indicator anywhere in the app, since there is no tab bar to show a label — see Do/Don't. **v3.1:** also the drag handle for relocating the pane itself within its tab (see Behavior — Drag to move), whenever the tab has 2+ panes — carved out from the close-pane button, which keeps its own click behavior.
4a. ~~Restored chip (v3.8, FR-19)~~ — **removed in v3.23**: a restored pane's header is identical to any other pane's. (Number kept so the rest of this list does not shift.)
4b. Synced button (v3.29, FR-23) — only while the tab's panes are linked, on every one of them, left of the close button. Text "Synced", `--text-xs`, text and `--border-width-sm` border `--color-warning`, `--radius-sm`, hover bg `--color-surface-elevated`. Never shrinks; the path gives way. Accessible name "Stop typing into all panes"; a click does that
5. Drop-zone overlay (transient — only exists while a sidebar row/session sub-item, or another pane's own header, is being dragged over a pane — see Behavior — Drag to split / Drag to move)

### Variants
| Variant | When to use |
|---|---|
| single (no dividers) | Tab has exactly one pane — the common case. Still shows the pane header (v1.4). |
| split | Tab has 2+ panes, arranged per the user's horizontal/vertical split choices |

### Sizes
N/A — panes fill available space; minimum pane size is `--pane-min-width` × `--pane-min-height` (160×120px — below this, further splitting of that pane is disabled, not silently allowed to overflow).

### States
| State | Visual change |
|---|---|
| default pane | border `--border-width-sm` `--color-border` between panes |
| focused pane (has keyboard input focus) | border `--border-width-sm` `--color-primary` around that pane only — critical: this is how the user knows which pane their typing goes to |
| synced pane (v3.29, FR-23) | border `--color-warning` on every pane of the tab except the focused one, which keeps `--color-primary`. Amber because a mistake here runs a command in several places; the text button means colour is not the only signal |
| divider default | 1px `--color-border`, invisible extra hit area `--pane-divider-hit-area` for easier grabbing |
| divider hover | divider color `--color-border-strong`; cursor becomes resize (row/col-resize per orientation) |
| divider dragging | divider color `--color-primary` while actively dragged |
| drop-zone active (a sidebar row/sub-item, or another pane, is being dragged over this pane) | see the dedicated drop-zone table below |
| pane header, draggable (v3.1 — its tab has 2+ panes) | cursor `grab` on hover over the header, outside the close-pane button |
| pane being dragged via its own header (v3.1) | opacity 0.4 on the whole pane while the drag is in progress — same treatment `Sidebar Session Sub-item`'s `dragging` state already uses, reused rather than invented fresh |

### Pane body (terminal area) — v3.3, amended v3.4

The pane's own box, around the `xterm.js` grid. Specified for the first time in v3.3; before it, the code used `--space-1` (4px) padding and `--radius-sm` corners with no spec behind them.

| Property | Value | Why |
|---|---|---|
| padding | **v3.4:** `--space-1` (4px) on all sides on the **normal** shell screen; **0** while a full-screen TUI has the terminal on its **alternate** screen. Switches the moment the terminal changes screen, with no transition | On the normal screen the inset keeps the prompt off the border (readability, the pre-v3.3 look). Full-screen TUIs (opencode, vim, htop) paint their own background into every cell, so any padding around them shows as a frame of a different colour, and over a translucent pane (FR-15) that frame shows the window behind it. The terminal reports which screen is active, so the pane follows it. |
| border | `--pane-divider-width` solid; `transparent` by default, `--color-primary` when focused (unchanged, see States) | The focus indicator stays on the pane's outer edge. The terminal grid starts directly inside it. |
| border-radius | **0** (square corners) on **both** screens (v3.4, user decision) | With no padding, a rounded corner would cut into the TUI's corner cells. Keeping the corners square on the normal screen too means the pane's outline doesn't change shape each time a TUI opens or closes. Other surfaces (menus, modals, sidebar rows) keep their radius tokens. |
| background | the terminal theme's background, carrying FR-15's window transparency (unchanged) | Stays on the pane, not on the grid. It paints the sub-cell remainder below. |
| sub-cell remainder | left at the **right and bottom** edges (grid anchored top-left, inside the padding when there is some), painted by the pane background | The grid holds whole character cells only. The pane is almost never an exact multiple of the cell size, so up to one cell width stays on the right and up to one line height at the bottom. The grid is not centred: that would put a gap on all four sides instead of two, and add alignment work for no clear gain. The remainder is not a margin to eliminate; the column count is already the largest that fits (FR-08 v1.23). |

**Consequence (accepted, v3.4):** the grid is about one column and one row larger on the alternate screen than on the normal one, so opening or quitting a TUI resizes the terminal once (one SIGWINCH). That resize already happened on every screen switch (FR-08 v1.22's scrollbar-strip fix); v3.4 only makes it a little bigger. Programs handle it like any window resize. Output on the normal screen reflows if a line was exactly at the old width.

**Pane header controls** (split ⬌ / ⬍ at the pane's top-right) keep floating over the terminal content as before. With no padding they now sit directly over the TUI's top-right cells, which is unchanged in kind (they already overlapped). They stay small and translucent enough not to hide content permanently. Don't move them into a reserved strip, because that would bring the margin back.

### Drop zones (drag-to-split targeting)

While a sidebar item (a `Sidebar Project List Item` in its 0/1-session mode, or a `Sidebar Session Sub-item`) is being dragged over a pane, that pane is divided by its two diagonals into **four triangular zones** — top, right, bottom, left — with no separate "center" zone. This is a deliberate simplification, not an oversight: this app has no per-pane tab strip for a center-drop ("add as a tab in this group," VS Code's convention) to mean anything — the sidebar itself is the only tab strip there is. Covering the whole pane with exactly four directional zones removes the ambiguous case by construction instead of specifying a dead zone.

**v3.1 — pane-to-pane drag reuses this exact same targeting.** When the drag source is another pane's own header instead of a sidebar item, the same four zones, same overlay treatment, and same directional mapping apply verbatim — see Behavior — Drag to move for what happens on drop (a relocation) instead of what's spawned/grafted.

| Zone | Trigger region | Visual feedback | Result on drop |
|---|---|---|---|
| Top | Upper triangle (between the two diagonals) | Overlay covers the top half: bg `--color-primary-bg-subtle`, `--border-width-md` solid `--color-primary` on the inner edge | Pane splits `column`; the dragged session becomes the new top sibling |
| Bottom | Lower triangle | Overlay covers the bottom half, same treatment | Pane splits `column`; the dragged session becomes the new bottom sibling |
| Left | Left triangle | Overlay covers the left half, same treatment | Pane splits `row`; the dragged session becomes the new left sibling |
| Right | Right triangle | Overlay covers the right half, same treatment | Pane splits `row`; the dragged session becomes the new right sibling |
| Invalid target (hovering a pane that belongs to the exact tab being dragged) | — | No overlay appears at all; cursor shows the platform's "not-allowed" affordance | Drop is rejected; the sidebar item returns to its normal state. Only applies when the drag source already has a live session (0-session sources have no "self" to collide with — every pane is a valid target for them) |
| Invalid target — dragging a pane onto itself (v3.1) | any zone of the pane currently being dragged | No overlay appears at all; cursor shows the platform's "not-allowed" affordance | Drop is rejected; the pane returns to its normal state. Only relevant to pane-sourced drags — a sidebar item never collides with itself this way |

The overlay's highlighted half previews the *resulting* pane's approximate bounds (half of the target pane), not the whole tab area — this stays accurate for a fresh split; when the drop lands on a pane that's already part of a same-direction split (auto-flatten, per `terminal.svelte.ts`'s `splitPane`), the preview still communicates "roughly here," which is sufficient given the actual final share is visible immediately after drop.

### Behavior
- Splitting a pane (via toolbar button, shortcut, or drag-to-split) divides it along the chosen axis; each resulting pane spawns its own independent PTY session — **except** drag-to-split from a source that already had a live session (a `Sidebar Project List Item` with 1 open session, or any `Sidebar Session Sub-item`), which reuses that exact session verbatim (nothing reconnects or flickers). Dragging a `Sidebar Project List Item` with **0** open sessions is the one case where drag-to-split *does* spawn a fresh session directly into the new pane — there's nothing existing to reuse (FR-08 v1.4).
- **Drag to split**: dropping a dragged sidebar item on a pane grafts (or spawns, per above) the session into the target tab's tree at the drop position (see the drop-zone table above for which edge maps to which split direction). If the source was a `Sidebar Project List Item` with exactly 1 session, that project's row updates to reflect it's now `active` wherever the graft landed. If the source was a `Sidebar Session Sub-item`, only that one sub-item's session moves — its siblings are unaffected. Dropping outside any pane is a no-op — no confirmation needed since nothing changed.
- **Drag to move (v3.1):** dragging a pane's own header (not a sidebar item) onto another pane relocates it. The dragged pane detaches from its current position in the tree — its sibling is promoted to fill the freed space, identical to the collapse that already happens when that pane is closed (see below) — then grafts at the drop position per the same directional zone mapping `Drag to split` uses. The exact PTY session moves with it; nothing reconnects or respawns, same guarantee sidebar-sourced drags with a live session already make. Because `Split Pane Container` only ever renders the active tab's own pane tree, this is inherently confined to panes within that one tab — there is no cross-tab case to define, unlike sidebar-sourced drags (which can already target any pane in the active tab regardless of which tab the dragged *session* itself belongs to). A pane that is the sole pane in its tab (the `single` variant) has no other same-tab pane to drop onto and is therefore not a drag source at all — same "no drag source with zero possible outcomes" rule `Sidebar Project List Item` already applies to its `grouped` mode. Dropping outside any pane, or back onto the position it started from, is a no-op.
- Dragging a divider resizes its two adjacent panes proportionally; other panes in the grid are unaffected.
- Closing a pane with a live foreground process shows the Close confirmation first (see Modal / Dialog, FR-27). If it's the tab's last remaining pane, closing it closes the tab itself, same as using Menu's "Close terminal" or a `Sidebar Session Sub-item`'s close button.
- Only one pane can be "focused" at a time; clicking anywhere in a pane (including its terminal content) focuses it.

### Accessibility
- Pane focus state must be visually unambiguous even for a user glancing quickly — this is a UI component conveying essential information (which pane receives keystrokes), so its 3:1 non-text contrast requirement is verified in design.md §7.
- Dividers are keyboard-operable: focus a divider (`Tab`), resize with `Arrow` keys in fixed increments.
- Drag-to-split has no keyboard equivalent — acceptable only because every outcome it can produce is also reachable via the toolbar split buttons (for splitting) or Menu/`Sidebar Session Sub-item` actions (for opening/switching/closing), which remain the accessible path.
- **RESOLVED v3.2 (PRD FR-08 v1.17):** drag-to-move now has a keyboard equivalent — `pane.moveLeft`/`moveRight`/`moveUp`/`moveDown` (default Alt+Shift+Arrow*, architecture.md §5.6), relocating the *focused* pane one step in the given direction. Reuses `pane.moveFocus*`'s own geometric-neighbor lookup to find which pane is adjacent, then the same detach-and-graft `movePaneWithinTab` uses for the drag path — no separate mechanism, no new tree logic. Same no-op rules as `pane.moveFocus*`: does nothing at the edge of the grid, and does nothing when the focused pane is its tab's only one (nothing adjacent to relocate onto).

### Do / Don't
- ✅ Do: always show which pane is focused, even with only one pane in the tab (subtle is fine, but never absent) — consistency prevents the user from having to "hunt" for focus when they do split later.
- ❌ Don't (v3.23): mark a restored pane in any way — no header chip, banner, toast or tint. The user asked for it to be removed; a restored pane looks like every other pane.
- ✅ Do: always render the pane header (v1.4) — it is load-bearing now, not decorative; without a tab bar, it's the only place a project/path is visible once you're looking at the terminal area.
- ✅ Do (v3.1): reuse the exact same 4-zone drop overlay and "not-allowed" invalid-target treatment for pane-sourced drags as sidebar-sourced ones — one drop-zone vocabulary for the whole component, not a second invented for the new source type.
- ❌ Don't (v3.3/v3.4): add padding to the pane body while a TUI is on the alternate screen, give the pane a border-radius, or reserve a strip for the pane header controls. Each brings back the frame around full-screen TUIs. The normal-screen `--space-1` inset is the only padding. See Pane body.
- ❌ Don't (v3.4): animate the padding change. A transition would resize the terminal grid on every frame and send the TUI a stream of window-size changes.
- ❌ Don't: let a pane shrink below its minimum size via drag — clamp the drag instead of allowing a pane to become unusably small.
- ❌ Don't: show a drop-zone overlay when the hovered pane belongs to the exact tab currently being dragged — that operation is invalid (a tree can't be grafted into itself) and must look unavailable, not just fail silently on drop.
- ❌ Don't: invent a fifth "center = move without splitting" zone — that reintroduces the per-pane-tab-strip concept this app doesn't have. If that capability is ever wanted, it's a new pattern to design deliberately, not a corner case to bolt on here.
- ❌ Don't (v3.1): let a single-pane tab's lone pane initiate a drag — it has no valid same-tab target, and a drag affordance with zero possible outcomes is worse than none (same rule `Sidebar Project List Item`'s `grouped` mode already follows).
- ❌ Don't (v3.1): let the pane-header drag handle swallow clicks meant for the close-pane button — carve it out of the draggable region exactly as sidebar rows already carve out their trailing controls.

---

## Find Bar (v3.26, FR-20)

**Purpose:** Searches one pane's terminal text. Floats over the top-right corner of the pane body.

### Anatomy
1. Text field — placeholder "Find…", accessible name "Find in terminal"
2. Count — "3/24", "1000+", "No results"; empty when the field is empty
3. Match case toggle ("Aa")
4. Previous match (↑), Next match (↓)
5. Close (✕)

### Sizes
| Part | Value |
|---|---|
| Position | `--space-2` from the pane body's top and right; `--z-sticky` |
| Bar | padding and gap `--space-1`; `--radius-md`; `--shadow-md`; bg `--color-surface-elevated`; border `--border-width-sm` `--color-border-strong` |
| Field | height `--control-height-sm`; 12rem preferred, shrinks first in a narrow pane; `--text-xs` |
| Buttons | `--control-height-sm` square, 16px / 1.5-stroke SVG icons |

### States
| State | Visual change |
|---|---|
| field focused | border `--color-primary` |
| button hover | bg `--color-surface`, icon `--color-text` |
| button focus-visible | inset `--color-focus` ring |
| Previous/Next with an empty field | disabled, opacity 0.4 |
| Match case on | bg `--color-primary-bg-subtle`, text `--color-text`, `--border-width-md` primary bar at the bottom (same look as the Title Bar's Active-terminals toggle) |

Match and current-match colours belong to the terminal preset, not to app chrome: design.md §4.5b.

### Behavior
- Opens with `terminal.find` (Ctrl+Alt+F) from a focused terminal, or right-click → "Find…". Pressing the shortcut again returns to the field and selects its text, without moving to another match.
- Enter = previous (older, upwards) match, Shift+Enter = next. Terminal output grows downwards, so the search starts at the newest line and Enter goes back in time.
- Escape anywhere in the bar closes it and returns focus to the terminal.
- Focusing the bar focuses its pane, so pane shortcuts act on the pane being searched.
- While open it replaces the split buttons, which use the same corner. The pane's split shortcuts still work.

### Accessibility
- `role="search"`; the count is a `role="status"` live region; Match case is an `aria-pressed` toggle with a constant name.
- Every icon button has an accessible name and a tooltip with its key.

### Do / Don't
- ❌ Don't: give the bar its own row in the layout. That would resize the terminal and make full-screen programs redraw.
- ❌ Don't: hardcode a highlight colour. It has to stay readable on seven terminal backgrounds.

---

## Program status (v3.37, FR-28)

**Purpose:** says on a sidebar row what the program in that terminal reports about itself. `ProgramStatusMark.svelte`.

| State | Shown | Colour |
|---|---|---|
| blocked | "needs you" | `--color-warning`, semibold |
| error | "failed" | `--color-danger`, semibold |
| done | "done" | `--color-text`, semibold |
| working | dot (`--space-1`, `--color-primary`), and "40%" if known | `--color-text-muted` |
| idle | nothing | |

- `--text-xs`, right of the name. The first three **replace the git branch**: the row has room for one of them, and this one is urgent. Beside a working program the branch stays.
- With several sessions each sub-item shows its own. A collapsed folder shows the most urgent of its members, but not "working".
- Always words, never colour alone; the row's accessible name includes them. The program's own message is the tooltip.
- Nothing moves or blinks.
- **On the phone's list (v3.38):** the same words, plus "working", at `--text-sm` in `--color-text` before the ›, with a `--space-2` dot in front that has the colour (`--color-warning`, `--color-danger`, else `--color-primary`): on glass only `--color-text` is used for text (design.md §4.8). "needs you" is semibold.

## Modal / Dialog

**Purpose:** Focused, blocking interaction for a self-contained task: Add/Edit Project form, confirmations (close tab/pane with running process, delete project). The Migration prompt (v3.0, was "Unlock screen") is a **full-page** pattern, not a Modal (see Patterns).

### Anatomy
1. Backdrop — covers the app, dismisses on click for non-destructive dialogs only
2. Container — centered
3. Header — title + close button
4. Body — form content or message
5. Footer — action buttons, right-aligned, secondary before primary in reading order (Cancel, then the primary action)

### Variants
| Variant | When to use | Key differences |
|---|---|---|
| form | Add/Edit Project | wider (480px), scrollable body if content exceeds viewport |
| confirm | Delete/close-with-running-process confirmations | narrower (360px), no scroll, primary button is `danger` variant when the action is destructive |

**Close confirmation (v3.36, FR-27)**, a `confirm` dialog that the backdrop does not dismiss:
- Title: "Close this terminal?" or "Close Terminal Navigator?". Buttons: Cancel, then `danger` "Close terminal" or "Close app". Escape and ✕ mean Cancel. The danger button never has the initial focus.
- One program: "**vim** is still running and will be stopped." Several: "3 programs are still running: **vim, node**. They will be stopped." Each name once, never its arguments.
- Afterwards the keyboard is back in the active terminal.
- Delete project adds: "Its terminals will be closed. Still running there: **node**."

**Focus (v3.36, all dialogs):** pressing the mouse on the backdrop does not take the focus out of the dialog, so Escape and Tab keep working.

### Sizes
| Size | Width | Max-height |
|---|---|---|
| form | 480px | 80vh |
| confirm | 360px | auto |
| settings (v3.42) — Settings Panel only; body without padding, two columns | `--modal-width-settings` (720px), at most the window minus `--space-8` | always `--modal-height-settings` (640px), at most 80vh, so that it does not jump between categories |

### States
| State | Visual change |
|---|---|
| entering | backdrop fades in (`--duration-base`), container scales from 0.98→1 + fades in, `--ease-out` |
| open | backdrop bg `--color-backdrop` |
| exiting | reverse of entering, `--duration-fast` |
| open, glass enabled (FR-14, v2.0) | container bg `--color-surface-elevated-glass` + `backdrop-filter: blur(var(--glass-blur))` + a 1px top rim in `--glass-edge`; backdrop layer unchanged (`--color-backdrop`). Alpha range `1.00 → 0.40` — wider than the Menu's because the `--color-backdrop` beneath already damps the content (design.md §4.6). Applies only when `--glass-intensity` > 0 — at 0 the container keeps solid `--color-surface-elevated`, drops the rim, and `backdrop-filter` is **not emitted at all** (NFR-9) |

### Behavior
- `Escape` closes non-destructive dialogs; for `confirm` dialogs guarding a destructive action, `Escape` is equivalent to Cancel (never to the destructive action).
- Clicking the backdrop closes `form` dialogs only if the form is unedited (pristine); if edited, backdrop click is a no-op and only explicit Cancel/close works — prevents accidental loss of typed data.

### Accessibility
- `role="dialog"`, `aria-modal="true"`, labelled by its header title.
- Focus moves to the first interactive element on open, and returns to the element that triggered the dialog on close.
- Focus is trapped within the dialog while open (`Tab`/`Shift+Tab` cycle within it).

### Do / Don't
- ✅ Do: put exactly one primary button in the footer (per the Button spec's rule) — **except** an all-autosave `form` dialog (v1.6: Settings Panel, see Patterns), whose footer holds only a dismiss action since there is no draft state to submit. This is the one documented exception; don't extend it to Add/Edit Project, which is explicitly not autosave (Behavior, above).
- ❌ Don't: use a `confirm` dialog for the Migration prompt (v3.0, was "Unlock screen") — it's a full-page pattern (see Patterns), not a dismissible overlay, since there is nothing behind it to see yet.

---

## Security Badge — REMOVED in v3.0

**This component no longer exists.** ADR-0014 removed master-password encryption entirely (project data is now a plain file, protected only by OS file permissions — the same protection level for every byte this app persists, no field-level distinction left). The badge made a true, specific claim while encryption existed ("this field's contents are encrypted, unlike the rest of the app"); once every field has identical protection, that claim can't be made honestly anymore — showing it everywhere would dilute it to decoration, showing it selectively would be arbitrary. Code already dropped both call sites (`Textarea.svelte`'s Notes field, and the old `UnlockScreen.svelte`) in the same change that removed the component file. This section is kept as a stub, not deleted outright, so a search for "Security Badge" in this document finds an explanation instead of silence — see design.md's Principle 3 (retired in place, same v3.0 change) for the full rationale, and its changelog entry for what else moved in the same pass.

**Consequence for `--color-security`/`--color-security-bg-subtle`:** not removed — repurposed. Their one surviving use in shipped code (`SettingsModal.svelte`'s Data-group export/import success flash) is a positive-confirmation signal now, unrelated to encryption. See design.md §3/§4.1 for the updated token role and why the CSS variable names themselves are deliberately left unchanged (a rename would require a code edit, out of scope for this documentation-only pass).

---

## Theme Preset Card (v1.6, FR-13)

**Purpose:** Lets the user pick one of the fixed terminal theme presets (design.md §4.5) — a self-demonstrating swatch, not an abstract color picker (there is no per-color custom picker in this app, by PRD decision).
**Use instead:** For a binary or small exclusive choice that isn't a color preview (e.g. sidebar position), use Segmented Control instead — don't force this component's visual weight onto choices that don't need a preview.

### Anatomy
1. Container — card, one per preset
2. Mini terminal preview — a small rectangle rendered in the preset's own `background`, showing 2–3 lines of sample mono text in `foreground` plus a short run of 4–5 ANSI colors (red/green/yellow/blue/cyan) as a compact swatch strip beneath the text — the preview *is* the proof, not a decorative stand-in
3. Preset name — below the preview, `--text-sm` / `--weight-medium`, `--color-text` (app-chrome text color, not the preset's own foreground — the label is UI chrome, not terminal content)
4. Selected indicator — checkmark icon, top-right corner of the card, shown only when selected

### Variants
None — one visual treatment; selection state is carried by States below, not a variant.

### Sizes
N/A — cards are laid out in a 2-column CSS grid (`grid-template-columns: repeat(2, 1fr)`, gap `--space-3`) inside the Settings Panel; width follows the modal's own content width, no fixed card width token needed. Card padding `--space-3`; mini preview fixed at a 16:9-ish rectangle sized to comfortably fit 2 lines of `--text-xs` mono text (implementer's call within that ratio — not pixel-critical, this is a preview, not real terminal content).

**v2.6 — the grid stays 2-column at 6 presets.** The roster grew from 4 to 6 (App Default, Dracula, Nord, Solarized Dark, Solarized Light, GitHub Light), i.e. 2 rows → 3 rows. Do not widen to 3 columns to "save vertical space": the Settings Panel body already scrolls (Modal `form` variant), and a third column shrinks each mini preview below the width where 2 lines of `--text-xs` mono text remain legible — which would defeat the preview's entire purpose (see Do/Don't). Vertical growth is free here; horizontal is not.

### States
| State | Visual change |
|---|---|
| default (not selected) | card border `--border-width-sm` `--color-border`, bg `--color-surface` |
| hover / focus-visible | card border `--color-border-strong`; focus-visible additionally gets the standard 2px `--color-focus` outline, offset 2px |
| selected | card border `--border-width-md` `--color-primary` (solid — **never** the gradient, see design.md §8); checkmark appears, `--color-primary` |

### Behavior
- Click selects the preset immediately — applies to every currently open terminal pane on click, no separate "Apply"/"Save" (Settings Panel autosaves per-control, see Patterns below). Exactly one card is selected at a time (radio semantics, not multi-select).
- No hover preview-swap of the panes behind the modal — the card's own mini preview is the only preview; committing is instant on click, matching this app's "perceived speed" principle (design.md Principle 1) rather than a two-step preview-then-confirm.
- **App Default's card is theme-aware (v2.6, design.md §4.5a).** It renders one card, not two, and its mini preview shows whichever variant the current chrome theme resolves to — so switching Appearance (Dark/Light/System) visibly re-renders this one card's preview while the other five stay put. Its label stays plain "App Default" in both themes: the card already *shows* which variant is active via the preview, so a "(Light)" suffix would restate what the swatch demonstrates. Selecting it persists the id `"app-default"` in both themes — never a variant-specific id.

### Accessibility
- Rendered as a radio-group (`role="radiogroup"` on the grid container, `role="radio"` + `aria-checked` per card), not plain buttons — this is a mutually-exclusive single choice.
- Arrow keys move selection between cards (same convention as Menu's item navigation); `Enter`/`Space` selects the focused card.
- Selection is conveyed by both the border color and the checkmark icon, never color alone.

### Do / Don't
- ✅ Do: render the mini preview using the preset's *actual* color values (background/foreground/a few ANSI colors) — it must be trustworthy evidence of what the terminal will look like, not a stylized abstraction.
- ❌ Don't: use `--color-accent-gradient` anywhere on this component, selected or not — see design.md §8.
- ❌ Don't: add a live full-app preview or a separate "Apply" step — selection is immediate (Behavior, above).
- ❌ Don't: render App Default as two separate cards ("App Default Dark" / "App Default Light") — it is one preset with one persisted id whose preview follows the chrome theme (design.md §4.5a). Two cards would imply two independently selectable settings and reintroduce the theme-dependent id §8 forbids.
- ❌ Don't: hard-code the mini preview's swatch text color to `--color-text` — the preview must use the *preset's* own `foreground`, which for a light preset is dark. A preview that stays light-on-dark while the real terminal renders dark-on-light is exactly the untrustworthy abstraction the first rule forbids.

---

## Keybinding Row (v1.6, FR-13)

**Purpose:** One row per rebindable action (architecture.md §5.6's registry — 22 actions as of architecture v1.32: clipboard, panes, terminal, tabs, sidebar) — shows the action's current combo and lets the user capture a new one, with live conflict detection.
**Use instead:** This is specific to the fixed action registry; don't repurpose it for arbitrary "pick a value from a list" needs — use Menu for those.

### Anatomy
1. Action label — plain text, left-aligned, `--text-sm` `--color-text` (e.g. "Copy selection", "Split pane down")
2. Combo chip(s) — the current key combination, rendered as small monospace tags (one chip per key segment, e.g. separate `Ctrl` `Shift` `V` chips, or one combined chip — implementer's call, but always `--font-family-mono`, `--text-xs`, bg `--color-surface`, border `--border-width-sm` `--color-border-strong`, `--radius-sm`, padding `--space-1` `--space-2`)
3. Rebind trigger — trailing ghost `Button`, sm, label "Rebind"
4. Inline status text (conditional) — appears only during `recording`/`conflict`/`rejected` states, below the chip(s)

### Variants
None — states (below) carry all visual differentiation.

### Sizes
| Size | Height | Padding |
|---|---|---|
| default | auto (content height + `--space-2` vertical) | `--space-3` horizontal, matching other Settings Panel rows |

### States
| State | Visual change |
|---|---|
| default | as Anatomy |
| hover / focus-visible (row) | bg `--color-surface-elevated`; Rebind button becomes visible (hidden until hover/focus, matching Sidebar Session Sub-item's close-button convention) |
| recording | combo chip area replaced by a placeholder chip reading "Press a key combination…", border `--border-width-md` `--color-primary` (pulsing per `--duration-slow`, respects `prefers-reduced-motion` → static if reduced), Rebind button becomes a "Cancel" ghost button in its place |
| conflict (captured combo already used by another action) | placeholder chip gets `--border-width-md` `--color-danger`; inline status text below reads "Already used by {other action label}", `--color-danger`, `--text-xs`; recording stays active so the user can immediately try a different combo — it does not auto-cancel |
| rejected (captured combo has no Ctrl/Alt/Cmd modifier) | same visual treatment as `conflict`; inline text reads "Must include Ctrl, Alt, or Cmd" — recording stays active, same reasoning |
| saved (briefly, after a successful capture) | chip(s) update to the new combo; inline status text below reads "Saved", `--color-text-muted`, fades after 2s — identical convention to Textarea's autosave status |

### Behavior
- Clicking "Rebind" enters `recording`: the row starts listening for the next keydown. `Tab` and `Escape` are never captured as part of a binding — `Escape` always cancels recording (reverts to the previous combo, no save) and **does not** propagate to close the Settings modal; `Tab` always ends recording as a cancel and moves focus normally (protects the modal's own focus trap). This is a deliberate override of Modal's global Escape-closes-dialog behavior, scoped to exactly this row, exactly while recording.
- Any other keydown is captured as the candidate combo (`event.preventDefault()` is called unconditionally during capture — this row is actively "owning" the next keystroke, the same discipline `TerminalPane.svelte`'s clipboard handler now follows after its 2026-07-20 fix, generalized here to every capture).
- Validation order on capture: (1) reject if no Ctrl/Alt/Cmd modifier present → `rejected`; (2) else check against every other action's current combo → `conflict` if it matches one; (3) else commit — persist immediately (no separate save step, Settings Panel autosaves) and enter `saved`.
- The conflict/modifier check re-runs against the in-memory keybindings map on every capture attempt while still recording — the user can retry immediately without re-clicking "Rebind."

### Accessibility
- `recording`/`conflict`/`rejected`/`saved` status text changes are announced via a polite live region (design.md §7 — same convention as Textarea's autosave announcements).
- The row's accessible name includes the action label and its current combo (e.g. `"Copy selection, currently Ctrl+Shift+C"`), not just the label — a screen reader user should be able to identify the binding without visually parsing chips.
- "Rebind"/"Cancel" is a real, keyboard-activatable `Button` — recording can be entered and exited without a mouse.

### Do / Don't
- ✅ Do: keep recording active through a `conflict`/`rejected` rejection — forcing the user to re-click "Rebind" after every failed attempt is unnecessary friction this app's speed principle doesn't want.
- ❌ Don't: allow a combo with no Ctrl/Alt/Cmd to be captured — an unmodified letter key would fire on every normal keystroke typed into the terminal (see design.md §8). This is a hard rule, not a soft warning.
- ❌ Don't: silently overwrite the other action when a conflict is detected — always block and require the user to choose a different combo.

---

## Segmented Control (v1.6, FR-13)

**Purpose:** A small, exclusive choice between 2 (occasionally 3) plainly-labeled options where a preview isn't needed — used for Settings Panel's sidebar-position toggle (Left / Right) and, as of v2.5, its appearance toggle (Dark / Light / System) — the component's first real 3-option instance — and, as of v3.8, its On/Off Session restore toggle.
**Use instead:** For a choice that benefits from a visual preview (e.g. theme), use Theme Preset Card. For a longer list of options, use Menu instead — this component doesn't scroll or support more than a handful of options.

### Anatomy
1. Container — a single pill-shaped track holding all options, border `--border-width-sm` `--color-border-strong`, `--radius-md`
2. Option(s) — one segment per choice, equal width, text label only (no icon required)

### Variants
None for MVP — text-label segments only.

### Sizes
| Size | Height | Font |
|---|---|---|
| default | `--control-height-md` (32px) | `--text-sm` / `--weight-medium` |

### States
| State | Visual change |
|---|---|
| segment default (unselected) | bg transparent, text `--color-text-muted` |
| segment hover | text `--color-text` |
| segment selected | bg `--color-primary`, text `--color-on-primary` (same solid pairing as Button primary — verified contrast, design.md §7) |
| segment focus-visible | outline 2px `--color-focus`, offset 2px |

### Behavior
- Click (or `Enter`/`Space` when focused) selects a segment immediately — applies instantly, no separate save step (same autosave philosophy as the rest of Settings Panel). Exactly one segment is selected at all times; there is no "none selected" state.
- Selecting a segment moves the whole selected-segment background in a single `--duration-fast` transition, not an instant snap — this is feedback, not decoration, so it stays even under reduced motion (it's a one-shot transition, not a loop or pulse).

### Accessibility
- `role="radiogroup"` on the container, `role="radio"` + `aria-checked` per segment.
- `ArrowLeft`/`ArrowRight` moves selection between segments (wrapping at the ends); `Enter`/`Space` also activates the focused segment directly (not required to move focus first).

### Do / Don't
- ✅ Do: keep option count small (2, at most 3) — this is a compact toggle, not a substitute for Menu.
- ❌ Don't: use this for a choice that needs a preview (colors, images) — Theme Preset Card exists for exactly that case.

---

## Patterns

### Migration prompt (full-page, not a Modal) — v3.0, renamed from "Unlock screen"

**Shown conditionally, not on every launch.** ADR-0014 removed master-password encryption; this screen now appears **at most once, ever, per pre-existing installation** — only when `init_store` reports the data file is still in the pre-ADR-0014 encrypted format. A fresh install, or any machine that's already migrated, goes straight to the project list and never sees this pattern at all. Component: `MigrationPrompt.svelte`.

Centered card (max-width 360px) vertically centered in the viewport, background is the plain `--color-background` (no sidebar/chrome visible yet). Composition, top to bottom: app name ("Terminal Navigator", `--text-2xl`/`--weight-semibold`), an explainer line (`--text-sm`/`--color-text-muted`) stating plainly what's happening and that it's one-time — e.g. "Your existing project data is still in the old encrypted format. Enter your previous master password once to migrate it — you won't be asked again." — `Input` (password variant, label "Previous master password"), primary `Button` ("Migrate", full-width of the card, v3.0 — was "Unlock"), error text shown via Input's own error-state styling after a failed attempt (message "Legacy password is incorrect," per design.md §6). **No `Security Badge`** — removed in v3.0 along with the component (design.md Principle 3). The card sits on a very subtle radial application of `--shadow-glow-primary` behind it — this remains the **only** place the signature gradient glow appears anywhere in the app (design.md Principle 2, re-examined and kept in v3.0 for a new reason: this is now the app's rarest and highest-stakes screen, not its most universal one). Vertical rhythm between elements: `--space-6` between the explainer and the input, `--space-4` between input and button.

### Add/Edit Project form (Modal, `form` variant)
Field order top-to-bottom: Name (Input, default), Path (Input, path variant — Browse button per FR-02), Setup commands (Textarea, one command per line), Notes (Textarea). `--space-6` between fields. Footer: Cancel (secondary) then Save (primary). On open for "Edit", fields are pre-filled; on open for "Add", Path's Browse button is the first focused element (the primary entry method per the user's stated preference) rather than the Name field.

**v3.7 — fixed destination (`Add project here`, opened from a `Sidebar Folder`'s Menu):** one extra line renders above the Name field, outside the form's field rhythm — `Adding to **{folder name}**`, `--text-sm` / `--color-text-muted`, with the folder name in `--weight-medium`. It is a statement, not a control: no picker, no clear button, no close affordance (see Sidebar Folder's Do/Don't for why the destination is fixed). `--space-4` between this line and the Name field, so it reads as context for the form rather than as its first field. Everything else — field order, focus target, footer, validation — is identical to the plain Add form, and the saved project appears at the end of that folder's member list with the folder expanded. The same modal reached from the Title Bar's "+ Add project" shows no such line at all.

### Terminal split grid area (renamed in v1.4 — was "Terminal tab + split grid area")
No tab bar (removed v1.4). The active tab's `Split Pane Container` fills the *entire* main content area, edge to edge, from the top of the window down. Switching which tab is active (via the sidebar) swaps the entire pane grid instantly (panes belonging to inactive tabs keep their PTY sessions alive in the background per architecture.md §5.3 — switching must never feel like "loading", reinforcing NFR-7). When no tab is open at all (fresh unlock, nothing clicked yet), this area shows an empty state: centered text, `--color-text-muted`, `--text-sm`, e.g. "Select a project from the sidebar to open a terminal here."

**Background, v2.3:** the empty state's container paints `--color-background-scrim`, not plain `--color-background` — it is the scrim owner for this region per design.md §4.7's layering rule (nothing renders beneath it; `body` deliberately paints nothing). When a pane *is* open, `Split Pane Container`/`TerminalPane` owns the scrim instead (via `paneBackground()`) and the empty state isn't in the DOM at all — the two are mutually exclusive by the surrounding `{#if}`, so there is never a moment both paint at once.

### Tooltip (v3.17)

**Purpose:** a short, themed hint for a control whose label or shortcut is not visible, replacing the native `title` bubble (slow, unstyled, ignores the theme). Implemented as a Svelte action, `use:tooltip={text}` (`src/lib/tooltip.ts`); `Button` exposes it as the optional `tooltip` prop.

**Anatomy:** a single shared bubble appended to `<body>` (so no ancestor can clip it): `--color-surface-elevated` fill, `--border-width-sm` `--color-border-strong` border, `--radius-sm`, `--shadow-md`, `--text-xs` / `--leading-xs` in `--color-text`, `--space-1` × `--space-2` padding, max width 20rem, `z-index: --z-tooltip`. No arrow, no animation (so reduced-motion needs no special case).

**Behavior:**
- **Mouse:** appears 500ms after the pointer enters; once any tooltip is open (or one closed within the last 600ms) the next appears immediately. Hides 120ms after the pointer leaves — unless the pointer moved onto the bubble itself (it is *hoverable*, WCAG 1.4.13).
- **Keyboard:** appears immediately on `:focus-visible` (never on mouse-focus), hides on blur.
- **Dismissal:** Escape, pressing the trigger, blur, or the trigger unmounting. Persistent otherwise — it does not time out while the pointer or focus stays.
- **Placement:** centered under the trigger, 6px below (the Title Bar sits at the window top), clamped 8px from the left/right viewport edges; flips above only when there is no room below.
- **Text:** `title` text is sentence case, no trailing period, and includes the live shortcut where one exists ("Hide sidebar (Ctrl+B)"). An empty/undefined text shows nothing.

**Accessibility:** `role="tooltip"`; while open the trigger carries `aria-describedby` pointing at it. It is a *description*, never the accessible name — the trigger keeps its own `aria-label`/visible text, so the tooltip text may repeat or extend it.

**Do / Don't:**
- ✅ Do give icon-only controls a tooltip (Title Bar: Settings, Add project, sidebar toggle, filter, clear, Minimize, Maximize/Restore, Close).
- ❌ Don't put anything interactive or essential in a tooltip — it is invisible to touch and to anyone who never hovers/focuses; essential information belongs in visible text.
- ❌ Don't add a second native `title` to the same element (double bubble).
- **Scope:** as of v3.17 only the Title Bar uses it. Other native `title` attributes (pane path/branch, folder name, modal titles are *not* tooltips) are unchanged and may migrate to this component later.

### Title Bar (v2.8, ADR-0013)

**Purpose:** Replaces the native OS title bar entirely (`decorations: false`, ADR-0013) — this is the app's only window chrome, always rendered, full window width, fixed to the very top of the app shell above both the sidebar and the terminal area. Height `--titlebar-height` (36px — v2.8 revives the token orphaned since v1.3's tab-bar removal rather than defining a new one).

**Anatomy — three zones in a single row, `--space-3` horizontal edge padding, `--space-2` gap between buttons within a zone:**
1. **Left zone:** a ghost icon `Button` ("Settings", ⚙), then a ghost `Button` ("+ Add project") — same pairing and order as the sidebar footer's old `.add-row`, just relocated. **Narrow windows (v3.15):** at a viewport width of 720px or less the words "Add project" collapse to a *visually-hidden* span (clip, not `display:none`), leaving only the "+"; the accessible name stays "+ Add project" at every width and a Tooltip ("Add project") appears on hover/focus. The 720px is a literal in a media query (media queries cannot read custom properties) — the value the withdrawn `--bp-sidebar-collapse` carried. This frees width for the search field; no layout otherwise changes.
2. **Tools zone (v3.9; was "center zone" through v3.8)**, **placed on the sidebar's side (v3.16)**. *Sidebar on the right* (`settingsStore.sidebarPosition === "right"`): right-aligned — it takes the free space after the left zone (`margin-left: auto`) and sits immediately before the window controls, separated by a `--space-3` gap plus a `--border-width-sm` hairline (`--color-border-strong`, `--control-height-sm` tall) so Minimize/Maximize/Close read as their own group. *Sidebar on the left* (the default; header class `tools-left`): the zone sits directly after "+ Add project", separated from it by the same `--space-3` gap and hairline, and the window controls take the free space (`margin-left: auto`) with no hairline of their own. The cluster therefore always sits at the bar edge nearest the panel it controls; the change is live when Settings → Sidebar position changes. Internal order and everything below are the same in both placements. It was moved from the bar's horizontal center by direct product request: search, sidebar toggle and filter are now one short pointer move from each other and from the window edge. Order inside the zone: (a) the project search field — **not the `Input` component** (v3.7 formalizes what v2.8 actually built: a bespoke `.search-input` local to this pattern, `--control-height-sm` height, `--text-xs`, reusing Input's surface/border/radius/focus tokens, with no visible label because Input's always-visible label line does not fit inside `--titlebar-height` — the accessible name comes from `aria-label="Search projects"`). It is flexible: preferred width 14rem, shrinking to a 6rem floor on a narrow window (window minWidth is 640px) rather than crowding the left zone. Inside the field, right-aligned: the **result count** (v3.13, see *Search field & clear control*) and the trailing **clear control** (v3.7) — deliberately not zone-level buttons, so the two buttons that follow stay outside the field. (b) a ghost icon `Button` for the sidebar show/hide toggle (v2.9, sidebar-panel glyph, outline/filled by state; see Sidebar show/hide toggle below). (c) **Active-terminals toggle (v3.22)** — a ghost icon `Button` between the sidebar toggle and the funnel; see *Active-terminals toggle* under Sidebar filters. (d) a ghost icon `Button` for the **filter menu** (v3.18, was the v3.5 active-only toggle; funnel glyph, outline while nothing is filtered, filled while any filter is on; accessible name constant "Filter projects", `aria-haspopup="menu"`, `aria-expanded`; tooltip "Filter projects", or "Filter projects (N on)" while N filters are on; see Sidebar filters below) at the cluster's trailing edge, with the `Menu` anchored to it. **Tooltips (v3.10):** the search field and the sidebar toggle show their *current* binding in a **Tooltip** (v3.17, below; e.g. "Hide sidebar (Ctrl+B)"), read live from the keybinding store because the shortcuts are rebindable; an unbound action shows the label alone. The tooltip is a description only — the accessible name stays the `aria-label`. **Filter indicator (v3.10, "any menu filter on" since v3.22):** while Invalid path or Git changes is on (the Active toggle has its own pressed state), the filter button also carries a `--space-2` `--color-primary` dot at its top-right, so the state is visible with the sidebar hidden; decorative (the funnel itself is filled and the tooltip states how many filters are on).
3. **Right zone, always right-anchored regardless of `settingsStore.sidebarPosition`:** three window-control buttons in fixed order — minimize, maximize/restore, close.

**Window controls (right zone) — states:**
| Button | Icon | Variant | Notes |
|---|---|---|---|
| Minimize | ─ | ghost, icon size | calls the window's minimize command |
| Maximize | □ | ghost, icon size | shown when the window is not maximized |
| Restore | ❐ | ghost, icon size | shown instead of Maximize when the window *is* maximized — the icon must track live window state (a resize/state-change listener, not just an optimistic flip on click), since the OS/WM can also change maximized state outside this button (double-click the bar, a WM snap gesture) |
| Close | ✕ | ghost, icon size, **scoped hover override** | same ✕ glyph already used for "close" everywhere else in this app (Modal, error-dismiss, session sub-item) |

The close button's hover is the one deliberate deviation from plain `ghost`: instead of ghost's usual `--color-surface-elevated` hover, it hovers to `--color-danger-bg-subtle` background with `--color-danger` icon color — matching the near-universal OS convention that the close control reddens on hover. This is a **component-local CSS override inside the Title Bar pattern only**, not a fifth `Button` variant — see Do/Don't.

**Search results dropdown (v3.19):** while the search field is focused and the *trimmed* query is non-empty, a listbox opens directly under the field so a project can be chosen without leaving it.

| Property | Value |
|---|---|
| Roles | input `role="combobox"` (`aria-expanded`, `aria-controls`, `aria-autocomplete="list"`, `aria-activedescendant`); panel `role="listbox"`; rows `role="option"` with `aria-selected` on the active one |
| Contents | the same projects the sidebar's flat filtered view shows (`filterProjects` — query + every active filter), **max 8**; overflow shows a muted "+N more" note (decorative; the count status already speaks the total); no match shows "No matching projects." Both notes sit **outside** the `role="listbox"` element, which owns only options |
| Row | name (`--text-sm`, v3.14 `<mark>` highlight) over path (`--font-family-mono`, `--text-xs`, `--color-text-muted`), both single-line ellipsis |
| Panel | `--color-surface-elevated`, `--border-width-sm` `--color-border`, `--radius-md`, `--shadow-md`, `--space-1` padding, `--z-dropdown`; width = field width, floor 16rem; right-aligned to the field when the tools cluster is right-aligned, left-aligned when it is `tools-left`, so it grows away from the window edge |
| Active row | `--color-surface` background (same as Menu hover); follows both arrow keys and pointer |

- **Keys:** ↓/↑ move (wrapping); **Enter** opens the active row, or the top row when none is highlighted; **Esc** closes the list first — a second Esc clears search/filters as before (v3.7); a changed query re-opens it — including retyping the very text that was dismissed (the dismissal is forgotten as soon as the text differs). ↑ with nothing highlighted goes to the last row.
- **Choosing** (click or Enter) opens the project exactly as a sidebar row click (switch to existing tab or open a new one) and closes the list; the query and sidebar filter stay in place. **Focus (v3.21):** after choosing, keyboard focus moves into the active tab's focused terminal pane (`focusActiveTerminal`, which waits a few frames for a brand-new tab's terminal to mount), so the user can type into the shell immediately; the search field gives up focus. **Matching is case-insensitive** (query and project name both lower-cased) — "ALPHA" finds "alpha-api".
- Options use mousedown `preventDefault` so the input keeps focus; blur closes the list. **The search field has no tooltip (v3.20):** it would sit over the first result, which Enter is about to open; the placeholder names the field and Ctrl+F is listed in Settings → Keybindings. No animation (Principle 1).

**Search field & clear control (v3.7):**

**Clear shortcut (v3.25):** `sidebar.clearSearch` (default Ctrl+Shift+F) empties the query **only**. Unlike ✕ and Escape it leaves every filter and the keyboard focus alone, so it works from inside a terminal. ✕ does not advertise it, because the two do different things.

The clear control is the app's existing ✕ close glyph (Modal, error banner, session sub-item), repurposed as "clear", and it clears **both** things that can narrow the list at once — the search query and the active-only filter — because that is the single question the user is asking: "show me everything again."

| Property | Value |
|---|---|
| Placement | trailing edge **inside** the search field's box, flush to its inner right edge (not a separate button beside the field — it belongs to the field it empties, and the center zone has no room to grow without shifting under the pointer) |
| Hit area | 24×24px, the field's full inner height (`--control-height-sm`) — meets design.md §7's minimum hit-area rule; the field's `padding-right` drops to 0 so the control owns that trailing square |
| Glyph | ✕, `--text-sm`, `--color-text-muted` at rest |
| Radius | `--radius-sm` (matches the field's own inner corner) |
| Result count (v3.13) | a `--text-xs` `--color-text-muted` "matches/total" (tabular figures) inside the field, immediately left of the clear control, rendered whenever the list is narrowed — a non-empty *trimmed* query **or** any filter on (v3.18; v3.13 had query only). While a "Git changes" pass is running the numerator shows "…" and the spoken form says "Checking git status". "matches" uses the exact predicate the sidebar list uses (`src/lib/project-filter.ts`, including every filter), "total" is every project, so "3/24" is literally "3 rows shown of 24". It never shrinks (the input gives up width first) and shows "0/24" with no special colour when nothing matches (the list already says "No matching projects."). Accessibility: the visible text is `aria-hidden`; a `role="status"` polite live region carries "3 of 24 projects" so typing announces the new count. |
| Visibility | rendered only when **something is clearable**: query non-empty **or** any filter is on. Never rendered disabled, never rendered empty-but-present — an inert control in a 36px chrome row is noise (Principle 1) |

**States:**

| State | Visual change |
|---|---|
| rest | glyph `--color-text-muted`, bg transparent |
| hover | glyph `--color-text`; bg transparent — no second box inside a box |
| focus-visible | outline 2px `--color-focus`, offset -2px (inset), per design.md §7's full-row convention |
| pressed | glyph `--color-text`, no bg change (the immediate effect — a visibly emptied field and an unfilled funnel icon — is the feedback) |

**Clear control behavior:**
- Clicking it empties the query **and** resets **every** filter (v3.18) to "show all", then returns focus to the field (so the user can immediately retype — the Ctrl+F convention of replacing a query, continued).
- `Escape` while the field has focus does the same thing (same single action, keyboard path) — except that while the results dropdown (v3.19) is open, the first `Escape` only closes it. `Escape` with nothing clearable is not intercepted — it must not steal the key from the rest of the app.
- The accessible name states exactly what will happen, computed from current state: both clearable → "Clear search and filter"; query only → "Clear search"; filter only → "Clear filter". It is not a static "Clear" — the filter half is otherwise invisible to a screen-reader user, since the funnel's own label lives on a different button.
- **Two controls, one action, when only the filter is on** — the funnel (tooltip "Show all projects", pressed state on) already clears the filter. This deliberate duplication is the same accepted pattern as `Sidebar Folder`'s chevron-vs-header-body collapse toggle and `Sidebar Project List Item`'s inline ✕ vs. Menu "Close terminal": two entry points, one action, both labelled honestly. Do **not** "fix" it by making the ✕ query-only, which would make the button's name a lie about what the user asked for.
- Bringing the list back to unfiltered also restores the tree view (folders and grouping reappear) — the filtered views' flat-list simplification (Sidebar active-only filter, v3.5) ends with them.
- No animation, no transition — the field's content simply collapses back to empty (Principle 1).

**Behavior:**
- The rebindable `sidebar.search` keybinding (v3.6, default Ctrl+F, architecture.md §5.6) moves keyboard focus into the center zone's search field and selects its current query, so typing replaces the old search — the same convention as a browser's own Ctrl+F. No new visual affordance; the field is already there. Like `sidebar.toggle`, it works with no active tab, and like every other app shortcut it does not fire while a modal is open.
- The empty space in each zone (anywhere not covered by an actual control) is the window's drag region — `data-tauri-drag-region="deep"` (not bare/unvalued) on the bar's root element, ADR-0013. Tauri's bare mode only counts a click as drag-region when the attributed element itself is the exact click target; since every zone is its own wrapping `<div>` between the root and its buttons, bare mode would silently miss the empty space *inside* a zone (e.g. the gap between ⚙ and "+ Add project") and only work in the wider gaps *between* zones. `deep` mode fixes that — any descendant with no clickable tag/role of its own (per Tauri's own `isClickableElement` check) still counts, so the whole documented "empty space in each zone" area works, not just the bar's outermost background.
- Double-clicking the drag region toggles maximize/restore automatically — this is Tauri's own native behavior for any element that resolves as a drag region (same mousedown handler that starts the drag also invokes `internal_toggle_maximize` on the second click), **not something this component implements itself**. Do not add a custom `dblclick` handler that also calls `toggleMaximize()` — it fires in addition to, not instead of, the native invoke, so one double-click ends up toggling twice and appears to do nothing.
- Resizing by dragging a window edge or corner is a **global app-shell behavior, not part of this component** — see design.md §5's resize-handle rule. The Title Bar's own bottom edge is not a resize handle.
- Sidebar-toggle behavior (click, hidden/shown state, icon) is unchanged from the pattern it was relocated from — see Sidebar show/hide toggle, below.

**Accessibility:**
- All six buttons are native `<button>` elements (the `Button` component) — full keyboard reachability (Tab order, Enter/Space activation) comes for free, same as everywhere else this component is used.
- Dragging to move or resize the window has no in-app keyboard equivalent — this is unchanged from the native-decorations baseline (window move/resize by mouse-drag has never had an app-level keyboard path) and OS-level window-management shortcuts (e.g. Alt+F7/F8 on Linux, Win+Arrow on Windows) are unaffected by `decorations: false` and remain the accessible path.
- Icon-only buttons keep explicit `aria-label`s ("Minimize", "Maximize"/"Restore" — matching current state, "Close"). **Glyphs (v3.11):** inline SVG (`currentColor`, 16×16, 1.5 stroke, round caps — the same convention as the sidebar-toggle and funnel icons), not the former ─ □ ❐ ✕ text characters, whose rendering depended on the system fallback font. **Focus ring (v3.12):** inside the Title Bar every `Button`'s `:focus-visible` ring is drawn **inset** (`outline-offset: -2px`, i.e. `-` `--border-width-md`) instead of the global 2px outset. The global ring needs 36px of height around a 32px icon button, and the bar is exactly `--titlebar-height` (36px), so the outset ring was clipped top and bottom at the window edge. Same colour (`--color-focus`) and width; this is the one sanctioned exception to design.md §7's default offset. **Tools group (v3.11):** the search field, sidebar toggle and filter sit in an element with `role="group"` and `aria-label="Sidebar tools"`. It is deliberately a group, not `role="toolbar"`: a toolbar promises arrow-key roving focus, which this cluster (it contains a text input) does not implement. **State semantics (v3.11, supersedes the v2.9/v3.5 "state-dependent label, no pressed state" rule):** the sidebar toggle has the constant name "Sidebar" with `aria-expanded` (true while shown); the filter has the constant name "Active projects only" with `aria-pressed` (true while filtering). A label that flips *and* carries a state attribute announces the state twice, and a flipping label alone hides the control's identity; the action wording ("Hide sidebar (Ctrl+B)", "Show all projects") lives in the visual `title` tooltip instead. Window Maximize/Restore keeps its flipping label — it is a pure action button with no state attribute.

**Do / Don't:**
- ✅ Do: keep the window-control trio right-anchored and in minimize → maximize/restore → close order on every platform — ADR-0013 chose one uniform layout, not a macOS-specific reordering.
- ✅ Do: treat the search field as this pattern's own bespoke field (`.search-input`) and keep it token-faithful to `Input`'s surface/border/radius/focus states. v3.7 settles the "unspecified — review needed" question v2.8's code comment raised, in favour of the bespoke field: giving `Input` a labelless/compact mode would widen a component used by five forms for one 36px-tall exception.
- ✅ Do: let the clear control occupy the field's own trailing 24×24 square — its hit area must not shrink to the glyph, and its accessible name must change with what it will actually clear.
- ✅ Do: implement the close button's hover as a scoped override local to this component.
- ❌ Don't: add a fifth `Button` variant (e.g. `"window-close"`) for the close hover — that widens every other `Button` call site's decision space for a treatment exactly one button in the whole app needs.
- ❌ Don't: let the maximize/restore icon go stale after an external state change (WM snap, double-click, OS shortcut) — it must reflect live state, not just the last click made through it.
- ❌ Don't: use bare `data-tauri-drag-region` (no value / `"true"`) on the bar's root expecting it to cover every zone's empty space — Tauri only treats that as a match when the attributed element itself is the click target, so it silently misses empty space inside a zone. Use `="deep"` — see Behavior above.
- ❌ Don't: add a custom `dblclick` handler that calls `toggleMaximize()` — Tauri already does this natively for any valid drag region; a second handler double-toggles and the window appears not to respond.
- ❌ Don't: assume the fix above is proven correct from code review alone — `data-tauri-drag-region`/native double-click handling are resolved below the DOM (wry/the window manager), invisible to jsdom and to reading the code. Verify empty-space dragging and double-click-to-maximize manually (this is exactly the class of launch/environment-dependent behavior `docs/qa/test-plan.md` §5.1's charter exists for).

### Sidebar layout

**v3.7 — user-resizable width; the breakpoint icon-rail collapse is withdrawn, not pending.** The sidebar's width is now a user-controlled value: default `--sidebar-width` (260px), clamped to the range `--sidebar-width-min` (180px) … `--sidebar-width-max` (480px), dragged by the handle described below, persisted in the settings store, and restored on every launch.

The v1.4 text here said the sidebar "collapses to a 56px icon-only rail below `--bp-sidebar-collapse`" and marked it ❌ not implemented. That spec is **withdrawn** rather than built: it went unbuilt for five minor versions, and it would now be the *second* mechanism deciding the same question — after a manual drag, a window narrow enough to trip a breakpoint would silently override the width the user just chose, and nothing in the app tells them which rule won. What the breakpoint existed to protect (the terminal area not being eaten on a narrow window) is covered instead by three things that are all present: the `--sidebar-width-max` clamp, the 50%-of-window cap below, and the full-hide toggle (Ctrl+B), which is one keystroke from either state. `--bp-sidebar-collapse` stays defined-but-unused in `tokens.css`, following the exact precedent that kept `--tab-height` after v1.3 removed its only consumer — a kept token is not a promise that something reads it.

**Resize handle (v3.7):**

| Property | Value |
|---|---|
| Visual | the sidebar's **existing** 1px divider — `border-right: var(--border-width-sm) solid var(--color-border)`, or `border-left` when `settingsStore.sidebarPosition === "right"`. The handle adds **no new line, no grip dots, no shadow** (Principle 1: flat surfaces are the default) |
| Hit area | 6px each side of that line, via the invisible `::after` overlay — **reuse `PaneNodeView`'s exact `.divider::after` mechanic** (`--pane-divider-width` 1px + `--pane-divider-hit-area` 6px, `inset: 0 calc(var(--pane-divider-hit-area) * -1)`), the same vocabulary design.md §5 already reuses for the window's own edge handles. No new token |
| Cursor | `col-resize`, on the hit area only |
| Placement | always on the terminal-area-facing edge of the sidebar, which follows `sidebarPosition` automatically — the handle is not mirrored by hand, it is the same element on the opposite border |
| Not rendered | while the sidebar is hidden (Ctrl+B / Title Bar toggle) — there is nothing to resize, and the width the user set is kept for when it returns |

**States:**

| State | Visual change |
|---|---|
| rest | the 1px `--color-border` line, unchanged from today |
| hover | that same 1px line becomes `--color-primary`; **width does not change** — thickening the line on hover would shift the terminal area by a pixel every time the pointer crossed it |
| dragging | line stays `--color-primary`; cursor `col-resize` is held for the whole drag (including over the terminal area, which would otherwise supply `text` and `pointer` cursors); text selection is suppressed for the duration |
| focus-visible | 2px `--color-focus` ring, 2px offset, on the line itself (design.md §7: every interactive element, no exceptions) |

**Behavior:**
- Dragging moves the sidebar's inner edge with the pointer. The **terminal area absorbs the change** — the sidebar never grows past the available space and the pane grid is never allowed to overflow. No transition, no easing: the width follows the pointer directly (Principle 1 — an animated width would lag the drag).
- **Effective max is `min(--sidebar-width-max, 50% of the app width)`.** The token bound is the normal case; the cap exists so a 480px sidebar cannot take most of a small window. `--sidebar-width-min` is a **hard floor** with no window-width exception — on a window too narrow to give both sides their minimum, the sidebar keeps 180px and the terminal area takes the squeeze (each pane already has its own `--pane-min-width`, and Ctrl+B is one keystroke away). One rule, stated once, instead of a floor that silently moves.
- **That 50% cap is display-only: the stored width is the user's intent, never silently rewritten by a window size.** A window narrow enough to cap the panel renders the capped width but leaves the stored value alone, so widening the window again restores what the user chose. The keyboard path obeys the same rule — its steps start from the *stored* width, not the rendered one, and `End` (the visible max) must not move *down* to the cap when the stored width is already wider than it. A **drag** likewise only lowers the stored width when its preview ended *below* the cap: a drag that stopped at the ceiling couldn't express anything wider, so it keeps a wider stored width instead of narrowing the preference.
- **A drag is a gesture, not a series of clicks:** pointer capture is taken for its duration (so a fast drag keeps tracking once the pointer leaves the 6px band and crosses the terminal area), `pointerdown`'s default is cancelled — which also costs the native focus a `mousedown` would have given the handle, so the handle focuses itself — and only a primary-button press starts one. A press that never moves persists nothing (which is also what keeps a double-click's two down/up pairs from saving before the reset's own save), and a gesture the webview cancels (`pointercancel`, or the window losing focus) aborts cleanly: no save, the preview rolls back to the width the drag started from, and the body-wide `col-resize`/no-selection state is dropped.
- **Double-clicking the handle resets** to the default (`--sidebar-width`), the same "double-click the splitter to undo my drag" convention OS file managers and IDEs use. This is also the only way back to the token default, so it must not be dropped as a nicety.
- **Persistence:** the width is stored as an **integer px value** (not rem, not a token name) in the settings store — `sidebar_position`'s neighbour, same unencrypted preferences file per ADR-0009/NFR-8. Rationale: the dragged value *is* a pixel measurement; round-tripping it through rem would make a 300px drag come back as 18.75rem and invite rounding drift. The stored value is clamped **on read as well as on write**, so a hand-edited or out-of-range number degrades to a usable width instead of an off-screen sidebar. Absent key → default. The `--sidebar-width` token is not removed: it remains the default *and* the reset target, so the "one source for the default" property survives.
- While either filtered view (search or active-only) is showing, the sidebar's **contents** are flat, but its **width** is unaffected — filtering never resizes the panel.

**Accessibility:**
- `role="separator"`, `aria-orientation="vertical"`, `tabindex="0"`, `aria-label="Resize sidebar"`, plus `aria-valuenow`/`aria-valuemin`/`aria-valuemax` in px — the WAI-ARIA window-splitter pattern, the same role `PaneNodeView`'s dividers already carry (those two set the role and `tabindex` but not the `aria-value*` trio; that omission is a pre-existing gap in the pane dividers, **flagged here rather than silently copied** — the sidebar handle must not inherit it).
- Keys move **the divider**, not the sidebar: `ArrowLeft`/`ArrowRight` in the divider's own geometric direction (a right-docked sidebar therefore grows when the arrow points left — no special-casing, no remapping). Step `--space-4` (16px) per press, `Shift` + arrow step `--space-16` (64px), `Home` = min, `End` = max. This deliberately differs from `PaneNodeView`'s 5%-per-press step: that divider splits an already-fixed space between two panes, while this one sets one absolute value.
- The handle is a **focused widget, not a global shortcut**, so it does **not** get a keybinding-registry entry (architecture.md §5.6's registry is for app-global actions that must fire regardless of focus; adding a folder/handle-local control there would make Ctrl-something mean "resize the sidebar" from inside a terminal, which is exactly the class of global shortcut this app has been careful not to add). Tab order: the handle sits between the sidebar's last row and the terminal area.
- Width changes are not announced as live regions — nothing to read out that the focused separator's own `aria-valuenow` doesn't already carry.

**v2.8:** the sidebar is now list-only — no header, no footer. It sits directly below the Title Bar and contains nothing but the scrollable list of top-level entries — each either a `Sidebar Project List Item` (optionally followed by its `Sidebar Session Sub-item` list when it has 2+ open sessions) or a `Sidebar Folder` header (optionally followed by its own indented member list, per that component's Anatomy) interleaved in one user-orderable sequence (FR-11, v1.8) — the list's total height is therefore dynamic, not fixed-row-height; the scroll container already handles this, no extra layout work needed. Search, the sidebar-toggle button, "+ Add project", and Settings all moved to the new Title Bar pattern above; Export/Import moved into the Settings Panel's new Data group (below). Nothing replaces them here — an empty header/footer would be dead chrome.

### Sidebar show/hide toggle (v1.4, icon updated post-FR-13, trigger set reduced v2.8, icon updated again v2.9)
A manual, user-driven, fully-implemented control — a separate axis from the resize handle (v3.7, see Sidebar layout above): the handle sets *width*, this toggle sets *presence* (fully hidden, 0px, gone until brought back). As of v3.7 the breakpoint collapse this paragraph used to defer to is withdrawn entirely, so this toggle is the only path to zero width — and the two controls must keep composing independently: resizing while shown, hiding, then showing again must restore the width the user chose, not the default. Two triggers as of v2.8 (was three), same state.

**v2.9:** the hamburger (☰) is replaced by a sidebar-panel glyph, and the icon is state-dependent again (unlike the v1.7 hamburger, which was deliberately one consistent glyph): an outline "collapse" icon when the sidebar is shown (the available action is hide), a filled "expand" icon when it's hidden (the available action is show). Both are inline SVG (`viewBox 0 0 24 24`, 16×16 display), `currentColor`-based so they follow `.btn-ghost`'s existing text-color/hover rule with no extra styling. This is a narrower reversal than it looks: v1.7 dropped state-dependence specifically to avoid a *directional* swap tied to `settingsStore.sidebarPosition` (◀ needing to become ▶ depending on which side the sidebar is docked). This icon still doesn't encode direction — both variants are left/right-agnostic — so it stays independent of sidebar position exactly as the hamburger did; only the icon's *style* (outline vs. filled), not orientation, changes with state.
1. A ghost icon `Button` in the Title Bar's center zone (trailing edge of the search field) — reachable regardless of whether the sidebar is currently shown or hidden, since the Title Bar itself is always rendered; hides or shows it.
2. The rebindable `sidebar.toggle` keybinding (design.md v2.7, default Ctrl+B, architecture.md §5.6) — flips the same state as the button above; no new visual affordance, works from either hidden or shown state, and unlike every other keybinding action does not require an active tab/pane to exist.

**Removed in v2.8:** the small floating ghost icon `Button` that used to sit fixed to the app shell's top corner (`--z-dropdown`), rendered only while the sidebar was hidden, was the sole way to bring the sidebar back once trigger 1 above lived *inside* the sidebar itself and disappeared with it. Now that trigger 1 lives in the always-visible Title Bar instead, it already reaches the hidden state directly — the floating button became a second control doing exactly the same thing, so it is removed rather than kept as a redundant fallback. `+page.svelte`'s `reveal-sidebar-wrap` and its CSS are dead code to delete, not a pattern to keep implementing.

No animation requirement beyond the existing transition tokens (Principle 1: perceived speed over decoration) — an instant width/visibility change is preferable to a slide that delays the terminal area reclaiming the space.

### Sidebar filters (v3.18; the active-only filter, v3.5, is the first of three)
Manual, session-only (not persisted across restarts) sidebar controls, reached from the Title Bar's filter button. They filter the list rather than hiding the panel, so they compose independently of the show/hide toggle — and with each other (**AND**) and with the search query.

#### Active-terminals toggle (v3.22)
The "Active" filter is the one the user reaches for most, so it is a **dedicated toggle button** in the Title Bar tools group — one click, no menu — instead of a menu item. Same predicate as before (project scope: at least one open terminal session) and it still combines (AND) with the menu filters and the search query.
- **Placement:** between the sidebar toggle and the funnel. Ghost icon `Button`, 16×16 inline SVG `currentColor`: a terminal window with a `>` prompt (outline when off, filled when on).
- **State:** constant accessible name "Active terminals only" + `aria-pressed` (v3.11 rule: never a flipping label). Tooltip carries the action — "Show only projects with open terminals" / "Show all projects", followed by the live `sidebar.toggleActive` binding (v3.25, default Alt+Shift+A), omitted when unbound.
- **Pressed look:** background `--color-primary-bg-subtle` (the sidebar's running-project wash, so the button and the rows it filters share one colour), icon `--color-text` (not `--color-primary`: green-600 on the dark surface is ≈3:1, too marginal for a state cue), plus a `--border-width-md` `--color-primary` bar along the bottom edge inset `--space-2` per side, so the state reads without relying on the wash alone. Hover keeps the wash.
- **Funnel independence:** the funnel's filled glyph, dot and "(N on)" tooltip count only Invalid path / Git changes. The result count and the search ✕ ("Clear search and filters") still treat Active as a filter, and the ✕ resets it.

- **Menu:** the funnel opens a `Menu` (anchored) of two **checkable** items, in this order — *Invalid path*, *Git changes* (v3.22: *Active projects* moved out to its own button) — plus a *Clear filters* item that appears only while a menu filter is on and resets those two only (it never touches the Active toggle). Checkable items `keepOpen` so several can be toggled in one visit; Escape or an outside click closes it, and Escape returns focus to the funnel. Opening the menu re-runs the git pass if "Git changes" is on.
- **"Active" is project scope:** a project with at least one open terminal session, regardless of whether that session belongs to the currently active tab. This reuses the sidebar row's existing `open`/`active`/`grouped` vocabulary. Filtering to *the* active tab's project was rejected as a one-row sidebar with no practical use.
- **"Invalid path":** projects whose folder no longer exists on disk — the same check that already drives the invalid-row styling (FR-01 edge case), so the filtered list and the red rows can never disagree.
- **"Git changes":** projects whose git work tree has uncommitted changes to **tracked** files (modified, staged, deleted, renamed). Untracked files are not counted. Projects that are not repositories, or whose status is unknown (git missing, timeout, another user's repo, or a repo whose own config defines filters/includes — e.g. Git LFS — which the app deliberately never runs git against, ADR-0016), **do not match** — unknown is never shown as clean *or* dirty. Projects without an open terminal are probed only while this filter is on (it spawns `git` per project, ADR-0016), at most 4 at a time, and re-runs when enabled, when the project list changes, and whenever the menu is opened.
- **Status data lives outside the Sidebar:** the invalid-path set and the git-dirty set are maintained by a renderless `ProjectStatus` component mounted by the page shell, not by `Sidebar` — the Sidebar is unmounted while hidden, but the Title Bar's menu and result count are not and read the same sets. (Hiding the sidebar must not freeze or corrupt the count.)
- **Filtered view is flat**, exactly like search (v3.5 extended that pre-existing simplification): folders/grouping are set aside while any filter or a query is active, and matching projects render as a flat list at top level.
- **Visual:** funnel glyph, inline SVG `currentColor`, 16×16. Outline while nothing is filtered, filled while any filter is on, plus the `--color-primary` dot (Title Bar, v3.10). Menu checkmark ✓ in `--color-primary`, in a fixed-width leading gutter so labels align checked or not.
- **Accessibility:** funnel: constant name "Filter projects", `aria-haspopup="menu"`, `aria-expanded`. Items: `role="menuitemcheckbox"` with `aria-checked`. (This replaces the v3.11 constant-name + `aria-pressed` toggle, which no longer fits a menu button.)
- **Empty states:** only the active filter (± search) keeps the v3.5 wording — "No active projects." / "No matching active projects."; "Git changes" while the pass runs — "Checking git status…"; any other combination — "No projects match these filters." (with a query: "No projects match this search and these filters."); search alone — "No matching projects."
- **Clearing (v3.7, widened v3.18):** the search field's clear control resets the query **and every filter**; the menu's *Clear filters* resets the filters only. Two entry points, one action, both labelled honestly (the accepted pattern, cf. folder chevron vs. header body).
- **Drag:** drag-to-split still works from a visible row. Sidebar reorder/merge/ungrouped-drop targets are disabled while any filtered view (search or filter) is showing, because the visible order is not the tree order — offering a drop there would write a misleading position.
- **Selection:** session-only state, deliberately not persisted, mirroring the show/hide toggle rather than a Settings preference.

### Sidebar drag-to-split (renamed in v1.4 — was "Tab drag-to-split")
*Note: this is one of two things a sidebar drag can now mean — dropping over a `Split Pane Container` pane (this pattern) vs. dropping over another sidebar row (`Sidebar Folder`'s Behavior, FR-11 v1.8). Same drag gesture and drag source, disambiguated entirely by what's under the cursor at drop time, same as the reorder-vs-merge disambiguation within the folder pattern itself.*
1. User presses and moves a `Sidebar Project List Item` (in its 0- or 1-session mode) or a `Sidebar Session Sub-item` past the browser's native drag threshold → the dragged element enters its `dragging` state (opacity 0.4); a translucent drag image follows the cursor. A `Sidebar Project List Item` in its `grouped` (2+ session) mode is not draggable at all — see that component's Behavior.
2. As the cursor moves over any `Split Pane Container`, the pane directly under the cursor computes which of its four triangular zones (Split Pane Container's Drop zones table) the cursor is in, and shows that zone's overlay. Moving between panes, or between zones within one pane, updates the overlay live — only one overlay is ever visible at a time.
3. If the drag source already has a live session and the cursor is over the pane holding that exact session, no overlay appears (invalid target, "not-allowed" cursor) — the same self-graft guard as before. A 0-session source has no such pane, so every pane is a valid target for it.
4. On drop over a valid zone: if the source had a live session, it grafts into the target pane's position, split along that zone's direction, and is reused (not respawned) — nothing reconnects or flickers. If the source had no session yet (a `Sidebar Project List Item` with 0 open tabs), a fresh one spawns directly into that new pane position instead. Either way, the target tab becomes active and the overlay clears.
5. On drop anywhere invalid (outside a pane, or on the source's own pane): no-op, the dragged element returns to its normal state — this is the browser's native drag-cancel behavior, not a custom animation to build.

This pattern has no dedicated component of its own — it's existing `Sidebar Project List Item`, `Sidebar Session Sub-item`, and `Split Pane Container` states composed into one interaction, which is why it's documented here rather than as a new spec entry.

### Settings Panel (v3.42, FR-13 — Modal, `settings` variant)

**Categories (v3.42).** Why: twelve groups in one 480px column had put everything below 24 keybinding rows, and appearance settings in three places. Modal's `settings` variant: a list of categories on the left, the chosen category's groups on the right. Only the right side scrolls; every category starts at its top. Opened from the Title Bar's ⚙ `Button`.

| Category | Groups, in order (specified below) |
|---|---|
| Appearance | App appearance (1), Terminal theme (2), Sidebar position (5), Glass effect, Window transparency |
| Terminal | Scrollback (8), Notifications (9), Session (7) |
| Shortcuts | Keybindings (4), Show from anywhere |
| Remote access | Remote access (10) |
| Data | Data (6) |

- **List:** `--settings-categories-width`, padding `--space-4` / `--space-3`, gap `--space-1`, right border `--border-width-sm` `--color-border`. Item: `--text-sm`, padding `--space-2` / `--space-3`, `--radius-md`, `--color-text-muted`; hover `--color-surface` with `--color-text`; selected like the active sidebar row (`--color-primary-bg-subtle`, `--border-width-md` bar in `--color-primary` on the left), `--color-text`, `--weight-medium`; focus `--color-focus`.
- **Right side:** padding `--space-6`, groups `--space-6` apart, `h3` headings.
- **Behavior:** opens in the category it was closed in, until the app is closed; first Appearance. The Title Bar's "Remote on" always opens Remote access. Changing category cancels a keybinding being recorded and a pairing code being shown, and clears an error.
- **Accessibility:** vertical `tablist`, `tab`, `tabpanel`. One tab stop; ↑ ↓ (also ← →) move and select, wrapping; Home and End.
- **Window up to 720px wide:** the list becomes a wrapping row above the groups, with a bottom border.
- **New settings** go into the category that fits; a new category only for three or more groups that fit none. ❌ Don't add a horizontal tab bar or a second level.

The groups (numbers are history, not order; where a group says what it sits between, the table above wins):

1. **Appearance** (v2.5) — one `Segmented Control` ("Dark" / "Light" / "System"), design.md §4.1a. Deliberately its own group, not folded into "Theme" below — this controls app-chrome color, §4.5 draws an explicit, load-bearing line between that and the terminal color presets in the next group, and collapsing the two headings would blur a distinction the design system otherwise goes out of its way to keep visible.
2. **Theme** — a `Theme Preset Card` grid (2 columns), one card per design.md §4.5 preset: App Default, Dracula, Nord, Solarized Dark, Solarized Light, GitHub Light (6 as of v2.6 — grid stays 2-column, see that component's Sizes). This group governs **terminal content** colors only; the Appearance group above governs app chrome. The two are deliberately separate systems (design.md §4.5), with exactly one link between them: App Default's card follows the Appearance setting (§4.5a).
3. ~~**Master password**~~ — **removed, v3.0 (ADR-0014).** Previously three `Input` (password variant) fields plus a `Security Badge` and a scoped "Change password" submit button — the app's master password concept no longer exists (ADR-0005/ADR-0010, its architectural basis, are both superseded by ADR-0014), so there's nothing left to rotate here. Kept as a stub line rather than silently renumbered away, so a reader following an old reference to "group 3" finds an explanation instead of a mismatch.
4. **Keybindings** — a list of `Keybinding Row`s, one per architecture.md §5.6's registry (19 as of v3.6), grouped visually by area (Clipboard: copy/paste; Panes: split/move-focus/pane-move; Terminal: zoom/close; Tabs: next/previous; Sidebar: show-hide/search) via a `--text-xs`/`--color-text-muted` sub-label, not a second heading level. A single `--text-xs`/`--color-text-muted` helper line under the section heading sets expectations honestly: "Some combinations may be intercepted by your desktop environment before this app sees them" — a plain disclaimer rather than attempting per-combo OS-reserved detection, which isn't reliable enough across platforms to promise (see architecture.md risk #5).
5. **Sidebar position** — one `Segmented Control` ("Left" / "Right").
8. **Scrollback** (v3.27, FR-21 — sits **between Sidebar position and Session**) — helper line "Lines of past output each terminal keeps", one `Segmented Control` ("1,000" / "5,000" / "20,000", default 5,000), then a second helper line: "Applies to open terminals right away. A shorter length discards their oldest lines; a longer one uses more memory." Both lines `--text-xs` / `--color-text-muted`.
9. **Notifications** (v3.28, FR-22 — sits **between Scrollback and Session**) — helper line "Notify when a long command finishes or a program needs you" (v3.37), one `Segmented Control` ("On" / "Off", default On), then a second helper line: "Only for commands that ran 10 seconds or more in a terminal you are not looking at." Both lines `--text-xs` / `--color-text-muted`.
7. **Session** (v3.8, FR-19 — numbered 7 to keep the existing group numbers stable; it sits **between Sidebar position and Data** in the visual order) — one `Segmented Control` ("On" / "Off") labelled "Restore previous session on launch", default **On**. The control's `aria-labelledby` points at that label. Under it, one `--text-xs` / `--color-text-muted` helper line: "Reopens your tabs and panes where you left off. Shells start fresh — running programs and scrollback are not kept." No new component: a two-option Segmented Control is the design system's existing answer for a small exclusive choice, and a separate Switch would be a second vocabulary for the same job. Turning it **Off** does not delete the saved layout and takes effect on the next launch; the helper line does not change with state.
10. **Remote access** (v3.30, FR-24 — sits **between Session and Data**) — helper line, one `Segmented Control` ("Off" / "On"; "On" reads "Starting…" meanwhile). While on: `Button` (secondary, sm) "Connect a phone", replaced by the QR code while one is shown (`--space-16` × 3 wide, `--color-qr-code` on `--color-qr-background` in **both** themes, because scanners need dark on light), with one line of instruction and "Cancel". Refused attempts: one line in `--color-warning`. Paired phones: a list with name, "Connected now" or the date added, and `Button` (ghost, sm) "Remove", visible also while off. Errors: `--color-danger`, `role="alert"`, saying what to do.
   - **Show from anywhere (v3.35, FR-26)**, right after Keybindings: a `.hint` saying what it does and where the desktop wants it, then the command in `--font-family-mono` `--text-xs` `--color-text` and a `Button` (secondary, sm) "Copy command", which reads "Copied" for 2 seconds. Not a Keybinding Row: the app cannot record or own this key.
6. **Data** (v2.8, relocated from the sidebar footer — FR-07 export/import, ADR-0008) — two `Button` (secondary, sm), "Export" and "Import", same pairing/order as before. Below them, the same status affordances the sidebar footer used to own, carried over verbatim rather than redesigned: a `--text-xs`/`--color-security` success flash ("Exported" / "Imported — project list replaced", fades after 3s — v3.0: `--color-security` here is now a plain positive-confirmation signal, not an encryption-trust one, see design.md §3) and an error banner (`--color-danger` text + a ✕ dismiss button, auto-clears after 8s — longer than the success flash, per design.md's v2.4 rule that an error carries a reason that has to be read). **Scoping change from v2.7:** this state now lives inside a modal instead of always-visible chrome, so it resets (clears any pending flash/error) whenever the Settings Panel closes — a stale "Exported" flash or dismissed error should never reappear the next time the modal is reopened.

(Group numbers 4–6 are kept as originally assigned rather than renumbered down to 3–5, matching the stub convention above — group 3 is a deliberate gap, not a typo.)

**Every group in this modal autosaves per-control** (the Appearance Segmented Control, Theme Preset Card selection, every Keybinding Row capture, the Sidebar position Segmented Control, the Session Segmented Control) — **unconditionally, as of v3.0.** Before ADR-0014, master password change was the one exception (its own explicit, scoped submit button, since it had real hard-to-reverse consequences); with that group gone, the modal is now a clean, single-pattern instance of the autosave philosophy the design system already applies to Notes/Textarea, with no exception left to carve out. **Data's Export/Import buttons remain their own third category** — not a saved setting at all, just a one-shot triggered action (like a `Button` anywhere else in the app), so "autosave vs. explicit submit" doesn't apply to them either way.

**Footer:** a single `Button` (secondary, "Done") — dismiss only, since nothing here needs a global "Save." `Escape` and backdrop-click both close the modal unconditionally (no pristine-check gate, unlike Add/Edit Project) — every applied setting is already saved the instant it was changed, so there's no accidental-data-loss risk the pristine gate exists to prevent elsewhere.

**Escape precedence:** while any `Keybinding Row` is in its `recording` state, `Escape` is consumed by that row (cancels recording) and does not reach the Modal's own Escape-to-close handler — see Keybinding Row's Behavior. Modal's normal Escape-to-close resumes the instant no row is recording.

### Remote access (v3.33, FR-24)

**Title Bar:** while remote access is on, the left zone shows `Button` (ghost) "Remote on · {n}" in `--color-warning`, n being the phones connected now; it opens Settings. It must never be on without this.

**Pairing question:** `Modal` (confirm), "Allow this phone?", with the phone's system, browser and Tailscale login. "Don't allow" / "Allow". Escape and ✕ mean no; a backdrop click does nothing. It opens wherever the user is in the app.

**The phone's page** (`/remote`), dark theme only. A list of tabs, one button per pane at least `--space-12` high (from v3.39 also the drawer's content, see below). A terminal keeps the computer's grid size: a bar with ☰ (v3.39, before: back), title, "A−", "A+", "Fit" (44px targets) above it. **Look (v3.33): liquid glass, design.md §4.8.** The bar is two capsules `--space-2` from the edges, back and title on the left, the tools on the right; the key row is one capsule at the bottom; messages are glass cards; the list groups each tab's panes in one glass card, a "›" on every row. "Fit" fills the width but does not go below 8px text; wider grids pan sideways. One finger up and down goes through the screen and then the history. Lost connection: a line in `--color-warning` above what was last seen. A phone that was removed shows nothing of the computer any more.

**Panes (v3.39, FR-29):** several panes sit below the bar and above the keys, `--space-1` apart, each with a `--border-width-sm` frame (`--color-border-strong`, `--radius-md`) and a caption in `--text-xs` on `--color-surface`: "1. folder" and the status. The pane that gets what is typed has its frame in `--color-text`. Upright: a column that scrolls (v3.43, below). On its side: the desktop's arrangement. A tap only selects (v3.40): the split never changes by itself. Each caption is `--space-8` high and ends with "⤢" ("Show only {pane}"), 44px wide, its touch area reaching `--space-3` into the terminal. While one pane is enlarged, the bar shows "⤢" in `primary` ("Show all panes"); this survives turning the phone and choosing another pane. One pane alone fills the page and runs on beneath the glass. The view stays at the last line with text, so a new terminal does not look empty. Orientation comes from `screen.orientation`, never from a media query: the open keyboard makes an upright page wider than high.

**Scrolling the panes (v3.43, FR-29):** upright only, with two or more panes. Why: sharing one screen left four panes about 13 lines each, and about 3 with the keyboard open.
- Each pane is 60% of the area between the bars, however many there are, so the next one always shows. While Type is on each takes 100%: all the keyboard leaves.
- A finger on a caption scrolls the column; one in a terminal goes through that terminal's history, as before, and never scrolls the column. The caption is therefore 44px high here, not `--space-8`. The column stops at the start of a pane (`scroll-snap-type: y mandatory`).
- Tapping a pane, choosing it in the drawer, turning Type on or off, turning the phone and "Show all panes" scroll to the selected pane unless all of it can be seen. So does anything typed. The browser's own bar appearing or going does not.
- A pane counts as on screen when at least half of it is: the dot on ☰ stands for the others, and "done" stays until its pane was on screen.
- Moves are smooth, except while Type is on or with `prefers-reduced-motion`.
- ❌ Don't pass a finger's movement on to the column at the end of a terminal's history → ✅ the caption is the only handle, so the page never moves while someone reads output.

**Compact or scrolling (v3.46, FR-29):** a toggle in the bar's tools, before "Type": icon `rows`, "Fit all panes on the screen", `aria-pressed`. Why: scrolling keeps each pane readable, compact shows at a glance what all of them are doing; which matters more changes with the task.
- Off (`ghost`, the default): the column above. On (`primary`, like "Fit"): the panes share the area between the bars in equal parts, nothing scrolls, captions are `--space-8` high, and Type changes nothing about it. "⤢" gives one pane the room.
- Only where it changes something: upright, two or more panes, none enlarged. "Show all panes" takes the same place, so the bar never has more than five tools.
- Kept on the phone (`localStorage`, `remote.compactPanes`), for all tabs. Switching back scrolls to the selected pane. A terminal that showed its newest lines still does after switching.
- ❌ Don't change the name with the state → ✅ the name stays and `aria-pressed` says which it is.

**Adding and closing a pane (v3.41, FR-29):** while Type is on, a caption's buttons are "+" ("New pane beside {pane}"), "⤢", "✕" ("Close {pane}"), each like "⤢" above. They are absent, not disabled, while Type is off: reading needs the room. A pane alone on screen gets the frame and caption too while Type is on, without "⤢", except when the keyboard leaves less than 220px. "+" is at 50% opacity until the new pane is there; that one is then selected, the split is shown even if one pane was enlarged, and the keyboard is open. After 10 seconds a glass card in the pane says "The new pane did not open. Check your computer." with "Try again". "✕" opens a modal glass `<dialog>` (`alertdialog`): "Close {pane}?", "Anything still running in it stops.", `Button` ghost "Keep open" and primary "Close pane" (not `danger`: red text is not allowed on glass, design.md §4.8). Escape and Back mean "Keep open". Neither button takes the keyboard away.

**Closing a session (v3.44, FR-29):** while Type is on, each tab's heading in the list and the drawer ends with "✕" ("Close session {tab}"), 44px; absent while Type is off. It asks with the same dialog as a pane: "Close {tab}?", "Its {n} terminals are closed, and anything still running in them stops." (one terminal: the pane's sentence), "Keep open" / "Close session". Closing the session on screen leads to the list, without "was closed on the computer".

**Icons (v3.44):** `src/lib/remote/Icon.svelte`, shapes from Lucide (ISC license, `static/lucide-license.txt`), `--space-6` (24px), 2 wide, `currentColor`, in 44px buttons. Where this file writes ☰, ⤢, +, ✕ or an arrow for the phone, it means `menu`, `enlarge` ("Show all panes": `shrink`), `rows`, `plus`, `close`, `left`/`down`/`up`/`right`. Why: as text characters their size depended on the phone's font, and most were small.
- **In a pane's caption (v3.45): `--space-4` (16px)**, the desktop's icon size; the touch area stays 44px. Why: 24px beside the caption's `--text-xs` name, in a bar of `--space-8`, outweighed the name. The bar, the keys, the list and the drawer keep `--space-6`.
- ✅ Copy a new shape from Lucide into `Icon.svelte`; the button carries the name. ❌ Don't use a text character as an icon on the phone, or add an icon package for a few shapes.

**Drawer (v3.39, FR-29):** ☰ opens a native `<dialog>`, one piece of glass. Upright: modal, up to 84% of the width, `--color-backdrop` behind; closes on a choice, ✕, a tap beside it, Escape or Android's Back. On its side: `--sidebar-width`, beside the terminals, stays open. ☰ has a `--color-warning` dot and the name "Terminals, one needs you" while a terminal out of sight is blocked. Rows: one per pane; choosing one opens its tab with that pane selected. The current one is filled with `--liquid-press`, semibold, with a `--space-1` bar in `--color-text` at its left.

**Not open (v3.39, FR-29):** below the tabs, the projects without a terminal, their sidebar folder on the right. Beside the heading is the "Type" toggle. Off: rows disabled at 70% opacity, "Turn on Type to open one of these on your computer." On: "Opening one runs its setup commands on your computer." After a tap "Opening…" until the terminal is there; after 10 seconds "{name} did not open. Check your computer, then try again."

**Files (v3.47, FR-30):** a group "Computer" with the row "Files" (`folder` icon; "Uploading…" while files are on their way, "Uploads wait for Type" while they do) between the tabs and "Not open", and a `folder` button, 44px, "Files of {tab}", in each tab's heading before "✕". Both open a native modal `<dialog>` over the whole page on plain `--color-background`: a long list to read, so no glass.
- Bar: "Folder above" (`up`; absent at the top), folder name `--text-lg` over its path in `--text-xs` `--color-text-muted`, ✕ "Close files". Below: `Button` (secondary) `upload` "Upload", and the toggle "Hidden" ("Show hidden files", `aria-pressed`).
- Rows: at least 52px, icon, name (wraps, never cut), size and date in `--text-xs`. Then "{n} more are not shown." or "This folder is empty."
- A file: `left` "Back to the folder", image preview if there is one, size and date, `Button` (primary) "Download". Android's Back goes from a file to its folder, then out.
- Type off: only "Turn on Type to see the files on your computer." and the `Button` "Type".
- Uploads: a strip at the bottom on `--color-surface`, at most 40% high: name, `<progress>` in `--color-primary`, or "Waiting", "Waits for Type", "Uploaded" or why it failed with "Try again"; ✕ cancels or clears.
- ❌ Don't start a download by tapping a row → ✅ show the file first; a tap while scrolling would fetch gigabytes.
- Names are shown with "�" for characters that are invisible or turn the text around (v3.48).

**Choosing text (v3.48, FR-31):** a finger resting for half a second chooses the word below it.
- Handles: a drop of `--space-5` in `--color-text`, edged with `--color-background` so that it stands out on any text, hanging below the letters with its corner at the end it moves; 44px to touch. On the last line it moves up as far as needed; at the side of the screen it hangs to the other side.
- Bar: one capsule of glass, centred, above the choice or, without room, below it: `Button` (ghost) "Copy" and, while Type is on, "Paste". "Copied" replaces them for a second, then all of it goes. Why no icon in the row of keys: a phone 360px wide has no room for an eighth key.
- A tap elsewhere puts it away and does nothing else.

**Writing on its side (v3.40, FR-29):** why: a phone on its side is about 393px high; Chrome's bar and the keyboard leave some 113px, less than our bar and keys together (136px).
- The row of keys becomes field, Ctrl, Esc, Tab, ←, ↓, ↑, →, `Button` (primary) "Send". The field: 44px high, solid `--color-background` (no glass on glass), `--border-width-sm` `--color-border-strong`, focused `--color-text`, `--font-family-mono` at `--text-base`; empty it says "Type for {pane}" in `--color-text-muted`.
- What is written stays in the field until Enter or Send, which send it and then Enter; with nothing written they send only Enter. Tab and arrows send what is written first, so completion works. Esc does not. Ctrl plus a letter leaves it alone. Backspace in the empty field deletes in the terminal. Turning the phone keeps it.
- Lower than 220px (the keyboard is open): the bar is hidden, only the selected pane is shown, at 8px on plain `--color-background`, and "Fit" does not shrink the computer's terminal to those few lines. Closing the keyboard brings back the split and the bar.
- Upright, letters still go to the terminal one by one.

**Typing (v3.31):** a "Type" toggle in the terminal's bar, `ghost` while off and `primary` while on. On: the phone's keyboard opens, and a row of 44px keys sits directly above it: Ctrl, Esc, Tab, ←, ↓, ↑, →. Ctrl applies to the next key only and is filled with `--color-warning` until then. Tapping the terminal opens the keyboard again. The view follows the cursor while typing, and returns to the left edge whenever the cursor fits there. When typing locks, the row and the keyboard go away.

**Fit while typing (v3.32):** "Fit" becomes a toggle, `primary` while on: the computer's terminal takes the rows and columns that fill the phone's screen, at 12px text or larger, and follows the keyboard, A−/A+ and rotation. Meanwhile the pane on the desktop shows a `Button` (secondary, sm) "Sized for your phone · Restore" at its bottom right, inset `--space-2`. The bar's buttons never close the phone's keyboard.
