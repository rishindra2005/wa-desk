//! Validation and rate limiting for issues reported by the frontend
//! (`report_ui_issue`).

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use wa_core::{AppError, ErrorKind, Result};

pub const MAX_TITLE: usize = 200;
pub const MAX_DETAIL: usize = 2000;
pub const MAX_SOURCE: usize = 64;
/// Reports accepted per [`WINDOW`]; extras are dropped.
pub const MAX_PER_WINDOW: usize = 20;
pub const WINDOW: Duration = Duration::from_secs(60);

/// Sliding-window limiter; the clock is injected so tests need no sleeping.
#[derive(Debug, Default)]
pub struct UiReportLimiter {
    hits: VecDeque<Instant>,
}

impl UiReportLimiter {
    /// Whether a report at `now` is accepted (and counted).
    pub fn allow(&mut self, now: Instant) -> bool {
        while let Some(&t) = self.hits.front() {
            if now.saturating_duration_since(t) >= WINDOW {
                self.hits.pop_front();
            } else {
                break;
            }
        }
        if self.hits.len() >= MAX_PER_WINDOW {
            return false;
        }
        self.hits.push_back(now);
        true
    }
}

/// A validated report, ready for the issue store.
#[derive(Debug, PartialEq, Eq)]
pub struct UiReport {
    pub kind: ErrorKind,
    pub source: String,
    pub title: String,
    pub detail: String,
}

fn clamp(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// Validate and normalise raw command arguments.
pub fn validate(kind: &str, title: &str, detail: &str, source: &str) -> Result<UiReport> {
    let kind: ErrorKind = serde_json::from_value(serde_json::Value::String(kind.to_owned()))
        .map_err(|_| AppError::invalid("unknown error kind"))?;
    let source = source.trim();
    if source.is_empty()
        || source.chars().count() > MAX_SOURCE
        || !source
            .chars()
            .all(|c| matches!(c, 'a'..='z' | '0'..='9' | '.' | '_' | '-'))
    {
        return Err(AppError::invalid("invalid issue source"));
    }
    let title = clamp(title.trim(), MAX_TITLE);
    if title.is_empty() {
        return Err(AppError::invalid("issue title is empty"));
    }
    let source = if source.starts_with("ui.") {
        source.to_owned()
    } else {
        format!("ui.{source}")
    };
    Ok(UiReport {
        kind,
        source,
        title,
        detail: clamp(detail, MAX_DETAIL),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefixes_and_clamps() {
        let r = validate("internal", &"t".repeat(500), &"d".repeat(5000), "open-link").unwrap();
        assert_eq!(r.source, "ui.open-link");
        assert_eq!(r.title.len(), MAX_TITLE);
        assert_eq!(r.detail.len(), MAX_DETAIL);
        assert_eq!(r.kind, ErrorKind::Internal);
        assert_eq!(
            validate("external", "t", "", "ui.x").unwrap().source,
            "ui.x"
        );
    }

    #[test]
    fn rejects_bad_input() {
        for s in ["", "Bad", "a b", "a/b", "é", &"a".repeat(65)] {
            assert_eq!(
                validate("internal", "t", "", s).unwrap_err().kind,
                ErrorKind::Invalid,
                "{s}"
            );
        }
        assert!(validate("nope", "t", "", "x").is_err());
        assert!(validate("internal", "  ", "", "x").is_err());
    }

    #[test]
    fn limiter_drops_21st_and_recovers() {
        let mut l = UiReportLimiter::default();
        let t0 = Instant::now();
        for i in 0..MAX_PER_WINDOW {
            assert!(l.allow(t0 + Duration::from_millis(i as u64)), "{i}");
        }
        assert!(!l.allow(t0 + Duration::from_secs(30)));
        assert!(l.allow(t0 + Duration::from_secs(61)));
    }
}
