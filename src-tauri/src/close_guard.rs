//! Whether the window may close while programs run in it (FR-27).

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Sent with the names of the running programs when closing was stopped.
pub const BLOCKED_EVENT: &str = "close-blocked";

/// Closing again this long after the question was asked counts as yes: if the
/// page can no longer show the question, the window must still close. A double
/// click on the close button is faster than this.
const INSIST_AFTER: Duration = Duration::from_secs(2);

/// When the question on screen was asked.
#[derive(Default)]
pub struct CloseGuard(Mutex<Option<Instant>>);

impl CloseGuard {
    pub fn may_close(&self, programs_run: bool, now: Instant) -> bool {
        let mut asked = self.0.lock().unwrap();
        !programs_run || now.duration_since(*asked.get_or_insert(now)) >= INSIST_AFTER
    }

    /// The user wants to keep the window: the next attempt asks again.
    pub fn declined(&self) {
        *self.0.lock().unwrap() = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_only_while_programs_run() {
        let guard = CloseGuard::default();
        assert!(guard.may_close(false, Instant::now()));
        assert!(!guard.may_close(true, Instant::now()));
    }

    #[test]
    fn a_double_click_is_not_an_answer_but_insisting_is() {
        let guard = CloseGuard::default();
        let asked = Instant::now();
        assert!(!guard.may_close(true, asked));
        assert!(!guard.may_close(true, asked + Duration::from_millis(300)));
        assert!(guard.may_close(true, asked + INSIST_AFTER));
    }

    #[test]
    fn after_no_the_question_is_asked_again() {
        let guard = CloseGuard::default();
        let asked = Instant::now();
        assert!(!guard.may_close(true, asked));
        guard.declined();
        assert!(!guard.may_close(true, asked + INSIST_AFTER * 10));
    }
}
