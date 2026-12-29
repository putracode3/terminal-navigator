//! FR-19 (Session Restore, layout only): persists the workspace *layout* —
//! tabs, pane split trees with proportions, the active tab, each tab's focused
//! pane, and every pane's working directory — to a machine-local
//! `session.json` (ADR-0015). Never persists processes or scrollback: every
//! restored pane is a fresh shell.
//!
//! Pure file I/O + validation. Anything that needs another module's state (a
//! pane's live cwd from `pty_manager`, whether a project still exists in
//! `project_store`) is passed in as a closure by the command layer, so this
//! module has no dependency on either and stays trivially testable.

use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// Bumped only on an incompatible change to the file shape. An unknown
/// version is treated as "no session" (ADR-0015), never as an error.
pub const SESSION_VERSION: u32 = 1;

/// Sanity bounds on what `load` will accept. A hand-edited or corrupt file
/// must not be able to make the frontend spawn thousands of shells.
const MAX_TABS: usize = 64;
const MAX_PANES_PER_TAB: usize = 64;
const MAX_DEPTH: usize = 16;
/// Across all tabs: the per-tab limits alone would still allow 4096 shells.
const MAX_TOTAL_PANES: usize = 256;
/// A layout at every limit above stays well below this.
const MAX_FILE_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SplitDirection {
    Row,
    Column,
}

/// One node of a tab's pane tree. Mirrors the frontend's `PaneNode`
/// (`terminal.svelte.ts`) minus the runtime-only parts (status, error, ids).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum PaneLayout {
    Leaf {
        cwd: String,
        /// Present only in an *incoming* snapshot, so the command layer can
        /// look up this pane's live cwd. Stripped before anything is written
        /// and never read back (ADR-0015): session ids are runtime-only.
        #[serde(default, rename = "sessionId", skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
    },
    Split {
        direction: SplitDirection,
        sizes: Vec<f64>,
        children: Vec<PaneLayout>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabLayout {
    pub id: String,
    pub project_id: Option<String>,
    pub project_name: String,
    /// Index of the focused pane among this tab's leaves, depth-first.
    pub focused_leaf: usize,
    pub root: PaneLayout,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLayout {
    pub version: u32,
    pub active_tab_id: Option<String>,
    pub tabs: Vec<TabLayout>,
}

#[derive(Debug, thiserror::Error)]
pub enum SessionStoreError {
    #[error("failed to write the session file")]
    Io(#[from] std::io::Error),
    #[error("failed to serialize the session layout")]
    Serialize,
}

impl PaneLayout {
    /// Runtime session id and directory of every pane, depth-first.
    pub fn sessions(&self) -> Vec<(&str, &str)> {
        match self {
            PaneLayout::Leaf { cwd, session_id } => session_id.iter().map(|id| (id.as_str(), cwd.as_str())).collect(),
            PaneLayout::Split { children, .. } => children.iter().flat_map(PaneLayout::sessions).collect(),
        }
    }

    fn leaf_count(&self) -> usize {
        match self {
            PaneLayout::Leaf { .. } => 1,
            PaneLayout::Split { children, .. } => children.iter().map(PaneLayout::leaf_count).sum(),
        }
    }

    /// Structural well-formedness: bounded depth, every split has ≥2 children
    /// and exactly one size per child, every size finite and positive.
    fn is_well_formed(&self, depth: usize) -> bool {
        if depth > MAX_DEPTH {
            return false;
        }
        match self {
            PaneLayout::Leaf { .. } => true,
            PaneLayout::Split { sizes, children, .. } => {
                children.len() >= 2
                    && sizes.len() == children.len()
                    && sizes.iter().all(|s| s.is_finite() && *s > 0.0)
                    // Each size can be finite while their sum overflows to
                    // infinity; normalizing would then collapse every pane to 0.
                    && sizes.iter().sum::<f64>().is_finite()
                    && children.iter().all(|c| c.is_well_formed(depth + 1))
            }
        }
    }

    /// Rescales every split's `sizes` to sum to 1 (the frontend's invariant),
    /// so a slightly-off hand-edited file still restores with sane proportions.
    fn normalize_sizes(&mut self) {
        if let PaneLayout::Split { sizes, children, .. } = self {
            let total: f64 = sizes.iter().sum();
            if total > 0.0 {
                for s in sizes.iter_mut() {
                    *s /= total;
                }
            }
            children.iter_mut().for_each(PaneLayout::normalize_sizes);
        }
    }

    fn for_each_leaf_mut(&mut self, f: &mut impl FnMut(&mut String, &mut Option<String>)) {
        match self {
            PaneLayout::Leaf { cwd, session_id } => f(cwd, session_id),
            PaneLayout::Split { children, .. } => children.iter_mut().for_each(|c| c.for_each_leaf_mut(f)),
        }
    }
}

impl SessionLayout {
    /// Replaces each leaf's cwd with its live directory where `live_cwd`
    /// knows one (keyed by the leaf's runtime `session_id`); leaves it
    /// untouched otherwise — the spawn-cwd fallback of ADR-0015.
    pub fn resolve_live_cwds(&mut self, live_cwd: impl Fn(&str) -> Option<String>) {
        for tab in &mut self.tabs {
            tab.root.for_each_leaf_mut(&mut |cwd, session_id| {
                if let Some(live) = session_id.as_deref().and_then(&live_cwd) {
                    *cwd = live;
                }
            });
        }
    }

    fn strip_runtime_ids(&mut self) {
        for tab in &mut self.tabs {
            tab.root.for_each_leaf_mut(&mut |_, session_id| *session_id = None);
        }
    }

    /// Makes a loaded layout safe to hand to the frontend (FR-19 edge cases):
    /// a cwd that no longer exists falls back to `home`, a project id that is
    /// no longer in the list becomes `None` (the pane restores as a plain
    /// terminal), and an out-of-range focus/active-tab reference is repaired.
    fn sanitize(
        &mut self,
        dir_exists: impl Fn(&str) -> bool,
        project_exists: impl Fn(&str) -> bool,
        home: &str,
    ) {
        for tab in &mut self.tabs {
            tab.root.for_each_leaf_mut(&mut |cwd, _| {
                if cwd.is_empty() || !dir_exists(cwd) {
                    *cwd = home.to_string();
                }
            });
            if tab.project_id.as_deref().is_some_and(|id| !project_exists(id)) {
                tab.project_id = None;
            }
            let leaves = tab.root.leaf_count();
            if tab.focused_leaf >= leaves {
                tab.focused_leaf = 0;
            }
            tab.root.normalize_sizes();
        }
        let active_ok = self
            .active_tab_id
            .as_deref()
            .is_some_and(|id| self.tabs.iter().any(|t| t.id == id));
        if !active_ok {
            self.active_tab_id = self.tabs.first().map(|t| t.id.clone());
        }
    }
}

/// Reads `path` only if it is a regular file of plausible size: opening a FIFO
/// would block launch, and an endless or huge file would exhaust memory.
fn read_bounded(path: &Path) -> Option<Vec<u8>> {
    if !std::fs::metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path).ok()?.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_FILE_BYTES).then_some(bytes)
}

/// Reads and validates `session.json`. `None` — never an error — for every
/// "nothing usable here" case: missing file, unreadable file, corrupt JSON,
/// unknown version, no tabs, or a structurally invalid / oversized layout.
/// The app must always start (FR-19). A bad file is left untouched on disk;
/// it is only replaced when the next layout is saved.
pub fn load(
    path: &Path,
    dir_exists: impl Fn(&str) -> bool,
    project_exists: impl Fn(&str) -> bool,
    home: &str,
) -> Option<SessionLayout> {
    let bytes = read_bounded(path)?;
    let mut layout: SessionLayout = serde_json::from_slice(&bytes).ok()?;
    if layout.version != SESSION_VERSION || layout.tabs.is_empty() || layout.tabs.len() > MAX_TABS {
        return None;
    }
    let well_formed = layout
        .tabs
        .iter()
        .all(|t| t.root.is_well_formed(0) && t.root.leaf_count() <= MAX_PANES_PER_TAB);
    let total_panes: usize = layout.tabs.iter().map(|t| t.root.leaf_count()).sum();
    if !well_formed || total_panes > MAX_TOTAL_PANES {
        return None;
    }
    layout.sanitize(dir_exists, project_exists, home);
    Some(layout)
}

/// Writes the layout atomically (temp file + rename — same pattern as
/// `settings_store`), with runtime session ids stripped. An empty workspace
/// is saved as an empty `tabs` list, which `load` reports as "no session" so
/// FR-01's launch behavior applies.
pub fn save(path: &Path, layout: &SessionLayout) -> Result<(), SessionStoreError> {
    let mut layout = layout.clone();
    layout.version = SESSION_VERSION;
    layout.strip_runtime_ids();
    let json = serde_json::to_string_pretty(&layout).map_err(|_| SessionStoreError::Serialize)?;
    write_atomic(path, json.as_bytes())?;
    Ok(())
}

fn write_atomic(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("session.json");
    let tmp_path = dir.join(format!(".{file_name}.tmp"));
    std::fs::write(&tmp_path, contents)?;
    // The file lists the user's working directories: owner-only, like the
    // project data file. Set before the rename, which keeps it.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp_path, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn leaf(cwd: &str, session: Option<&str>) -> PaneLayout {
        PaneLayout::Leaf { cwd: cwd.to_string(), session_id: session.map(str::to_string) }
    }

    fn tab(id: &str, project: Option<&str>, root: PaneLayout) -> TabLayout {
        TabLayout {
            id: id.to_string(),
            project_id: project.map(str::to_string),
            project_name: "demo".to_string(),
            focused_leaf: 0,
            root,
        }
    }

    fn two_pane_tab() -> TabLayout {
        tab(
            "t1",
            Some("p1"),
            PaneLayout::Split {
                direction: SplitDirection::Row,
                sizes: vec![0.3, 0.7],
                children: vec![leaf("/a", Some("s1")), leaf("/b", Some("s2"))],
            },
        )
    }

    fn layout(tabs: Vec<TabLayout>) -> SessionLayout {
        SessionLayout {
            version: SESSION_VERSION,
            active_tab_id: tabs.first().map(|t| t.id.clone()),
            tabs,
        }
    }

    fn everything_exists(_: &str) -> bool {
        true
    }

    #[test]
    fn save_then_load_roundtrips_tabs_tree_sizes_and_focus() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        let mut original = layout(vec![two_pane_tab()]);
        original.tabs[0].focused_leaf = 1;

        save(&path, &original).unwrap();
        let loaded = load(&path, everything_exists, everything_exists, "/home/u").unwrap();

        assert_eq!(loaded.active_tab_id.as_deref(), Some("t1"));
        assert_eq!(loaded.tabs[0].focused_leaf, 1);
        assert_eq!(loaded.tabs[0].project_id.as_deref(), Some("p1"));
        match &loaded.tabs[0].root {
            PaneLayout::Split { direction, sizes, children } => {
                assert_eq!(*direction, SplitDirection::Row);
                assert_eq!(sizes, &vec![0.3, 0.7]);
                assert_eq!(children.len(), 2);
            }
            other => panic!("expected a split, got {other:?}"),
        }
    }

    #[test]
    fn save_strips_runtime_session_ids_from_the_file() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        save(&path, &layout(vec![two_pane_tab()])).unwrap();

        let on_disk = std::fs::read_to_string(&path).unwrap();
        assert!(!on_disk.contains("sessionId"), "session ids are runtime-only: {on_disk}");
        assert!(!on_disk.contains("s1"));
    }

    #[test]
    fn save_leaves_no_leftover_temp_file() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        save(&path, &layout(vec![two_pane_tab()])).unwrap();
        let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names, vec![std::ffi::OsString::from("session.json")]);
    }

    #[test]
    fn load_is_none_for_a_missing_file() {
        let dir = tempdir().unwrap();
        assert!(load(&dir.path().join("session.json"), everything_exists, everything_exists, "/h").is_none());
    }

    #[test]
    fn load_is_none_for_corrupt_json_and_leaves_the_file_alone() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        std::fs::write(&path, "{ not json").unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ not json");
    }

    #[test]
    fn load_is_none_for_an_unknown_version() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        let mut l = layout(vec![two_pane_tab()]);
        save(&path, &l).unwrap();
        l.version = 99;
        let json = serde_json::to_string(&l).unwrap();
        std::fs::write(&path, json).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());
    }

    #[test]
    fn an_empty_workspace_loads_as_no_session() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        save(&path, &layout(vec![])).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());
    }

    #[test]
    fn a_missing_directory_falls_back_to_home() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        save(&path, &layout(vec![two_pane_tab()])).unwrap();

        let loaded = load(&path, |p| p == "/a", everything_exists, "/home/u").unwrap();
        let PaneLayout::Split { children, .. } = &loaded.tabs[0].root else { panic!() };
        assert_eq!(children[0], leaf("/a", None));
        assert_eq!(children[1], leaf("/home/u", None));
    }

    #[test]
    fn a_deleted_project_restores_as_a_plain_terminal() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        save(&path, &layout(vec![two_pane_tab()])).unwrap();

        let loaded = load(&path, everything_exists, |_| false, "/h").unwrap();
        assert_eq!(loaded.tabs[0].project_id, None);
    }

    #[test]
    fn out_of_range_focus_and_unknown_active_tab_are_repaired() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        let mut l = layout(vec![two_pane_tab()]);
        l.tabs[0].focused_leaf = 9;
        l.active_tab_id = Some("gone".to_string());
        save(&path, &l).unwrap();

        let loaded = load(&path, everything_exists, everything_exists, "/h").unwrap();
        assert_eq!(loaded.tabs[0].focused_leaf, 0);
        assert_eq!(loaded.active_tab_id.as_deref(), Some("t1"));
    }

    #[test]
    fn malformed_trees_are_rejected_not_repaired() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        // sizes/children length mismatch
        let bad = tab(
            "t1",
            None,
            PaneLayout::Split {
                direction: SplitDirection::Column,
                sizes: vec![1.0],
                children: vec![leaf("/a", None), leaf("/b", None)],
            },
        );
        save(&path, &layout(vec![bad])).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());

        // a split with a single child
        let lonely = tab(
            "t1",
            None,
            PaneLayout::Split { direction: SplitDirection::Row, sizes: vec![1.0], children: vec![leaf("/a", None)] },
        );
        save(&path, &layout(vec![lonely])).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());

        // sizes that are each finite but whose sum overflows: normalizing would
        // turn every proportion into 0 (a zero-width pane)
        let overflow = tab(
            "t1",
            None,
            PaneLayout::Split {
                direction: SplitDirection::Row,
                sizes: vec![1e308, 1e308],
                children: vec![leaf("/a", None), leaf("/b", None)],
            },
        );
        save(&path, &layout(vec![overflow])).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());
    }

    #[test]
    fn oversized_layouts_are_rejected() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        let tabs: Vec<_> = (0..=MAX_TABS).map(|i| tab(&format!("t{i}"), None, leaf("/a", None))).collect();
        save(&path, &layout(tabs)).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());
    }

    // --- security audit 2026-12-22 (L11) ---

    /// Each tab within its own limit must not add up to thousands of shells.
    #[test]
    fn the_total_number_of_panes_is_bounded_across_tabs() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        let full_tab = |i: usize, panes: usize| {
            tab(
                &format!("t{i}"),
                None,
                PaneLayout::Split {
                    direction: SplitDirection::Row,
                    sizes: vec![1.0; panes],
                    children: vec![leaf("/a", None); panes],
                },
            )
        };
        save(&path, &layout((0..4).map(|i| full_tab(i, 64)).collect())).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_some(), "256 panes still restore");
        save(&path, &layout((0..5).map(|i| full_tab(i, 64)).collect())).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());
    }

    #[test]
    fn an_oversized_file_is_not_read() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        save(&path, &layout(vec![two_pane_tab()])).unwrap();
        let mut text = std::fs::read_to_string(&path).unwrap();
        text.push_str(&" ".repeat(2 * 1024 * 1024)); // still valid JSON
        std::fs::write(&path, text).unwrap();
        assert!(load(&path, everything_exists, everything_exists, "/h").is_none());
    }

    #[cfg(unix)]
    #[test]
    fn a_special_file_does_not_block_launch() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        assert!(std::process::Command::new("mkfifo").arg(&path).status().unwrap().success());
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(load(&path, everything_exists, everything_exists, "/h").is_none());
        });
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(3)), Ok(true), "load blocked on a FIFO");
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_readable_by_its_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        // An existing file from an older version gets tightened too.
        std::fs::write(&path, "{}").unwrap();
        save(&path, &layout(vec![two_pane_tab()])).unwrap();
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
    }

    #[test]
    fn sizes_that_do_not_sum_to_one_are_normalized() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("session.json");
        let t = tab(
            "t1",
            None,
            PaneLayout::Split {
                direction: SplitDirection::Row,
                sizes: vec![1.0, 3.0],
                children: vec![leaf("/a", None), leaf("/b", None)],
            },
        );
        save(&path, &layout(vec![t])).unwrap();
        let loaded = load(&path, everything_exists, everything_exists, "/h").unwrap();
        let PaneLayout::Split { sizes, .. } = &loaded.tabs[0].root else { panic!() };
        assert_eq!(sizes, &vec![0.25, 0.75]);
    }

    #[test]
    fn resolve_live_cwds_overrides_only_where_a_live_cwd_is_known() {
        let mut l = layout(vec![two_pane_tab()]);
        l.resolve_live_cwds(|sid| (sid == "s1").then(|| "/moved".to_string()));
        let PaneLayout::Split { children, .. } = &l.tabs[0].root else { panic!() };
        assert_eq!(children[0], leaf("/moved", Some("s1")));
        assert_eq!(children[1], leaf("/b", Some("s2")), "no live cwd → spawn cwd kept");
    }

    /// The exact JSON the frontend sends (camelCase, `type` tag) must
    /// deserialize — the layer the FR-11 `folderId` bug lived at.
    #[test]
    fn deserializes_the_frontend_snapshot_shape() {
        let json = r#"{"version":1,"activeTabId":"t1","tabs":[{"id":"t1","projectId":null,"projectName":"Home","focusedLeaf":0,
            "root":{"type":"split","direction":"column","sizes":[0.5,0.5],"children":[
              {"type":"leaf","cwd":"/a","sessionId":"abc"},{"type":"leaf","cwd":"/b","sessionId":"def"}]}}]}"#;
        let parsed: SessionLayout = serde_json::from_str(json).expect("frontend snapshot must deserialize");
        assert_eq!(parsed.tabs[0].project_id, None);
        let PaneLayout::Split { direction, children, .. } = &parsed.tabs[0].root else { panic!() };
        assert_eq!(*direction, SplitDirection::Column);
        assert_eq!(children[1], leaf("/b", Some("def")));
    }
}
