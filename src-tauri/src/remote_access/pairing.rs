//! Pairing a phone (ADR-0019, rules 3 and 6): the desktop offers a one-time
//! secret as a QR code, a phone redeems it, and the user confirms on the
//! desktop.

use std::time::{Duration, Instant};

use tokio::sync::oneshot;
use uuid::Uuid;

use super::secret;

/// How long an offer can be redeemed, and how long a request waits for the
/// user's answer.
pub const LIFETIME: Duration = Duration::from_secs(120);
/// Wrong secrets after which the open offer is withdrawn.
const MAX_WRONG_SECRETS: u32 = 5;

struct Offer {
    secret_hash: String,
    expires: Instant,
    wrong: u32,
}

struct Request {
    id: Uuid,
    name: String,
    answer: oneshot::Sender<bool>,
}

#[derive(Default)]
pub struct Pairing {
    offer: Option<Offer>,
    request: Option<Request>,
    refused: u32,
}

impl Pairing {
    /// Opens a new offer and returns its secret. Replaces an earlier offer.
    pub fn offer(&mut self, now: Instant) -> String {
        let secret = secret::generate();
        self.offer = Some(Offer { secret_hash: secret::hash(&secret), expires: now + LIFETIME, wrong: 0 });
        self.refused = 0;
        secret
    }

    /// Uses up the offer. The receiver gets the user's answer; it fails if the
    /// request is dropped.
    pub fn redeem(&mut self, secret: &str, name: String, now: Instant) -> Option<(Uuid, oneshot::Receiver<bool>)> {
        let valid = self.offer.as_ref().is_some_and(|o| now < o.expires && o.secret_hash == secret::hash(secret));
        if !valid {
            self.refused += 1;
            if let Some(offer) = &mut self.offer {
                offer.wrong += 1;
                if offer.wrong >= MAX_WRONG_SECRETS {
                    self.offer = None;
                }
            }
            return None;
        }
        self.offer = None;
        let (answer, answered) = oneshot::channel();
        let id = Uuid::new_v4();
        self.request = Some(Request { id, name, answer });
        Some((id, answered))
    }

    /// `false` if that request is no longer waiting.
    pub fn answer(&mut self, id: Uuid, accept: bool) -> bool {
        match self.request.take_if(|r| r.id == id) {
            Some(request) => request.answer.send(accept).is_ok(),
            None => false,
        }
    }

    /// The phone stopped waiting.
    pub fn withdraw(&mut self, id: Uuid) {
        self.request.take_if(|r| r.id == id);
    }

    pub fn cancel(&mut self) {
        *self = Self::default();
    }

    pub fn waiting(&self) -> Option<(Uuid, &str)> {
        self.request.as_ref().map(|r| (r.id, r.name.as_str()))
    }

    /// Refused attempts since the last offer was opened.
    pub fn refused(&self) -> u32 {
        self.refused
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn phone() -> String {
        "Phone".to_string()
    }

    #[test]
    fn a_secret_works_once_and_the_answer_reaches_the_phone() {
        let (mut p, now) = (Pairing::default(), Instant::now());
        let secret = p.offer(now);
        let (id, mut answered) = p.redeem(&secret, phone(), now).unwrap();
        assert_eq!(p.waiting(), Some((id, "Phone")));
        assert!(p.redeem(&secret, phone(), now).is_none(), "one-time");
        assert!(p.answer(id, true));
        assert_eq!(answered.try_recv(), Ok(true));
        assert!(p.waiting().is_none());
    }

    #[test]
    fn a_secret_expires_after_two_minutes() {
        let (mut p, now) = (Pairing::default(), Instant::now());
        let secret = p.offer(now);
        assert!(p.redeem(&secret, phone(), now + LIFETIME).is_none());
        assert_eq!(p.refused(), 1);
    }

    #[test]
    fn nothing_can_be_redeemed_without_an_offer() {
        let (mut p, now) = (Pairing::default(), Instant::now());
        assert!(p.redeem("", phone(), now).is_none());
    }

    #[test]
    fn a_new_offer_replaces_the_old_one() {
        let (mut p, now) = (Pairing::default(), Instant::now());
        let old = p.offer(now);
        let new = p.offer(now);
        assert!(p.redeem(&old, phone(), now).is_none());
        assert!(p.redeem(&new, phone(), now).is_some());
    }

    #[test]
    fn five_wrong_secrets_withdraw_the_offer() {
        let (mut p, now) = (Pairing::default(), Instant::now());
        let secret = p.offer(now);
        for _ in 0..5 {
            assert!(p.redeem("wrong", phone(), now).is_none());
        }
        assert!(p.redeem(&secret, phone(), now).is_none());
        assert_eq!(p.refused(), 6);
    }

    #[test]
    fn answering_a_phone_that_gave_up_reports_it() {
        let (mut p, now) = (Pairing::default(), Instant::now());
        let secret = p.offer(now);
        let (id, answered) = p.redeem(&secret, phone(), now).unwrap();
        assert!(!p.answer(Uuid::new_v4(), true), "someone else's request");
        drop(answered);
        assert!(!p.answer(id, true));
    }
}
