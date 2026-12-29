//! Notices when a foreground command finishes (FR-22, ADR-0018).
//!
//! The kernel records which process group owns a terminal: the shell's own
//! while it shows a prompt, the command's while one runs. Sampling that needs
//! no shell configuration and works for every shell with job control.

use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub struct FinishedCommand {
    /// The process name of the command's first program, as the kernel has it
    /// (at most 15 bytes). Never its arguments, which can hold secrets.
    pub command: String,
    pub duration: Duration,
}

struct Run {
    group: i32,
    name: String,
    started: Instant,
}

/// One session's view of its foreground command.
#[derive(Default)]
pub struct CommandWatch {
    run: Option<Run>,
}

impl CommandWatch {
    /// Takes one sample. Returns the command that has just finished, if it ran
    /// for at least `min`. Programs that follow each other without the shell
    /// being seen in between count as one command.
    pub fn observe(
        &mut self,
        foreground: i32,
        shell: i32,
        now: Instant,
        min: Duration,
        name_of: impl Fn(i32) -> Option<String>,
        is_stopped: impl Fn(i32) -> bool,
    ) -> Option<FinishedCommand> {
        if foreground != shell {
            let run = self.run.get_or_insert_with(|| Run { group: foreground, name: String::new(), started: now });
            if run.group == foreground {
                // Read every time: the first sample can precede the exec.
                if let Some(name) = name_of(foreground) {
                    run.name = name;
                }
            }
            return None;
        }
        let run = self.run.take()?;
        let duration = now.duration_since(run.started);
        // Ctrl+Z also hands the terminal back to the shell.
        if duration < min || is_stopped(run.group) {
            return None;
        }
        Some(FinishedCommand { command: run.name, duration })
    }
}

#[cfg(target_os = "linux")]
pub fn process_name(pid: i32) -> Option<String> {
    let name = std::fs::read(format!("/proc/{pid}/comm")).ok()?;
    Some(String::from_utf8_lossy(&name).trim_end().to_string())
}

#[cfg(target_os = "linux")]
pub fn is_stopped(pid: i32) -> bool {
    // "pid (name) state ...": the name may itself contain parentheses.
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .is_ok_and(|stat| stat.rsplit_once(") ").is_some_and(|(_, rest)| rest.starts_with('T')))
}

/// A program of this shell that Ctrl+Z has stopped. Background jobs are not
/// reported: shell plugins keep helpers running there.
#[cfg(target_os = "linux")]
pub fn stopped_job(shell: i32) -> Option<String> {
    let children = std::fs::read_to_string(format!("/proc/{shell}/task/{shell}/children")).ok()?;
    let stopped = children.split_whitespace().filter_map(|pid| pid.parse().ok()).find(|pid| is_stopped(*pid))?;
    process_name(stopped)
}

#[cfg(not(target_os = "linux"))]
pub fn stopped_job(_shell: i32) -> Option<String> {
    None
}

#[cfg(not(target_os = "linux"))]
pub fn process_name(_pid: i32) -> Option<String> {
    None
}

#[cfg(not(target_os = "linux"))]
pub fn is_stopped(_pid: i32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHELL: i32 = 100;
    const MIN: Duration = Duration::from_secs(10);

    /// Feeds `(second, foreground group)` samples; returns what finished.
    fn run(samples: &[(u64, i32)], stopped: bool) -> Vec<(String, u64)> {
        let start = Instant::now();
        let mut watch = CommandWatch::default();
        samples
            .iter()
            .filter_map(|&(at, group)| {
                let now = start + Duration::from_secs(at);
                watch.observe(group, SHELL, now, MIN, |g| Some(format!("cmd{g}")), |_| stopped)
            })
            .map(|f| (f.command, f.duration.as_secs()))
            .collect()
    }

    #[test]
    fn reports_a_long_command_once_when_the_shell_is_back() {
        assert_eq!(run(&[(0, SHELL), (1, 7), (8, 7), (13, SHELL), (14, SHELL)], false), [("cmd7".into(), 12)]);
    }

    #[test]
    fn ignores_a_command_shorter_than_the_minimum() {
        assert_eq!(run(&[(1, 7), (10, SHELL)], false), []);
    }

    #[test]
    fn does_not_add_up_short_commands_separated_by_a_prompt() {
        assert_eq!(run(&[(1, 7), (8, SHELL), (9, 8), (16, SHELL)], false), []);
    }

    /// `make && make install`: the prompt never shows in between.
    #[test]
    fn treats_commands_with_no_prompt_between_them_as_one() {
        assert_eq!(run(&[(1, 7), (8, 9), (14, SHELL)], false), [("cmd7".into(), 13)]);
    }

    #[test]
    fn a_suspended_command_has_not_finished() {
        assert_eq!(run(&[(1, 7), (20, SHELL), (21, SHELL)], true), []);
    }

    /// The first sample can land between fork and exec, when the new process
    /// still carries the shell's name.
    #[test]
    fn uses_the_name_the_command_has_after_it_started() {
        let start = Instant::now();
        let mut watch = CommandWatch::default();
        let mut at = |s, group, name: Option<&str>| {
            let name = name.map(String::from);
            watch.observe(group, SHELL, start + Duration::from_secs(s), MIN, |_| name.clone(), |_| false)
        };
        at(0, 7, Some("zsh"));
        at(1, 7, Some("cargo"));
        at(2, 7, None);
        assert_eq!(at(20, SHELL, None).unwrap().command, "cargo");
    }
}
