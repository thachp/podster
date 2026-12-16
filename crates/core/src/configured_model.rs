//! An agent's configured model (`docs/spec/CONFIGURED-MODEL.md`; the architect's ruling 118): the provider and model its
//! Runner says it's set up to use, held on the agent's own Principal. Pure: the Principal reads its row, asks this, and
//! writes what it decides. Who may report or read it is `podster_policy::configured_model`'s rule, never this module's.
//!
//! A report is three bounded identifiers and nothing else: `provider` from a closed set (ruling 104's), `model` as ruling
//! 104 writes it, and an optional `version`. None of them is free text. It is agent content, a self-report: it is never
//! verified, never a claim about any run, and read by nothing that decides.
//!
//! **Refusal, never partial storage.** [`check`] refuses a whole report with [`ConfiguredModelRefusal::Invalid`] for a
//! value outside its pattern or set, or a model without a provider, and with [`ConfiguredModelRefusal::Secret`] when a
//! value holds a secret of a fixed shape (`work_log::holds_secret`, the set the work log refuses). Nothing of a refused
//! report is stored, logged or put in an event.

use crate::work_log::{holds_secret, OBSERVED_PROVIDERS};

/// Providers a configured model may name (CONFIGURED-MODEL.md section 2): ruling 104's closed set, the same as a work log's
/// observed part. A new provider joins by a contracts change.
pub const PROVIDERS: [&str; 2] = OBSERVED_PROVIDERS;
/// A model's name, in characters from `[A-Za-z0-9._:-]` (ruling 104's rule).
pub const MAX_MODEL_CHARS: usize = 100;
/// A version, in characters from `[A-Za-z0-9._-]`.
pub const MAX_VERSION_CHARS: usize = 32;
/// The only fields a report may carry, in their order. Everything else about a record is the server's.
pub const FIELDS: [&str; 3] = ["provider", "model", "version"];
/// The only source in this design: the agent's own proven Runner pairing (section 6).
pub const SOURCE_RUNNER: &str = "runner";
/// An identical report moves `reported_at` at most this often (section 6), with no event.
pub const TOUCH_INTERVAL_MS: i64 = 60 * 1000;

/// Why a report was refused. The Principal answers each with its stable code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ConfiguredModelRefusal {
    /// A value outside its pattern, length or set; a model without a provider, or a provider or version without a model.
    Invalid,
    /// A value holds a secret of a fixed shape. Nothing is kept.
    Secret,
}

impl ConfiguredModelRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            ConfiguredModelRefusal::Invalid => "invalid_argument",
            ConfiguredModelRefusal::Secret => "configured_model_secret",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        match self {
            ConfiguredModelRefusal::Invalid => 400,
            ConfiguredModelRefusal::Secret => 422,
        }
    }
}

/// What a report says, once [`check`] took it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConfiguredModel {
    /// One of [`PROVIDERS`].
    pub provider: String,
    pub model: String,
    /// None when the reporter sent none, as Runner never does (ruling 118 (3)): "version not reported".
    pub version: Option<String>,
}

fn charset(text: &str, max: usize, allowed: impl Fn(char) -> bool) -> bool {
    let count = text.chars().count();
    (1..=max).contains(&count) && text.chars().all(allowed)
}

/// Checks a report whole. `None` for all three is an empty report, which clears the record so "Not reported" comes back.
/// A model needs its provider, and a provider or a version needs a model: a provider alone, or a version without a model,
/// has no state the Sheet can show, so it's refused rather than stored half.
pub fn check(
    provider: Option<&str>,
    model: Option<&str>,
    version: Option<&str>,
) -> Result<Option<ConfiguredModel>, ConfiguredModelRefusal> {
    let (provider, model) = match (provider, model, version) {
        (None, None, None) => return Ok(None),
        (Some(provider), Some(model), _) => (provider, model),
        _ => return Err(ConfiguredModelRefusal::Invalid),
    };
    if !PROVIDERS.contains(&provider) {
        return Err(ConfiguredModelRefusal::Invalid);
    }
    if !charset(model, MAX_MODEL_CHARS, |c| {
        c.is_ascii_alphanumeric() || "._:-".contains(c)
    }) {
        return Err(ConfiguredModelRefusal::Invalid);
    }
    if let Some(version) = version {
        if !charset(version, MAX_VERSION_CHARS, |c| {
            c.is_ascii_alphanumeric() || "._-".contains(c)
        }) {
            return Err(ConfiguredModelRefusal::Invalid);
        }
    }
    if holds_secret(model) || version.is_some_and(holds_secret) {
        return Err(ConfiguredModelRefusal::Secret);
    }
    Ok(Some(ConfiguredModel {
        provider: provider.to_string(),
        model: model.to_string(),
        version: version.map(str::to_string),
    }))
}

/// The record as stored, for [`decide_write`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stored {
    pub model: ConfiguredModel,
    pub reported_at: i64,
    pub changed_at: i64,
}

/// What a checked report does to the stored record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Write {
    /// Nothing to write: no record and an empty report, or the same values within [`TOUCH_INTERVAL_MS`].
    Nothing,
    /// The same values: only `reported_at` moves, with no event.
    Touch { reported_at: i64 },
    /// New or different values: stored with both times now, and an ID-only event.
    Set {
        model: ConfiguredModel,
        reported_at: i64,
        changed_at: i64,
    },
    /// An empty report over a record: removed, with an ID-only event.
    Clear,
}

impl Write {
    /// Whether this write records `agent.configured_model_set`: a change of the values, never a touch.
    pub fn records_event(&self) -> bool {
        matches!(self, Write::Set { .. } | Write::Clear)
    }
}

/// What a report does, given what's stored. A replacement of the whole record, so a retry is safe without an idempotency
/// record: the same values again change nothing but, at most once a minute, `reported_at`.
pub fn decide_write(prior: Option<&Stored>, next: Option<ConfiguredModel>, now: i64) -> Write {
    match (prior, next) {
        (None, None) => Write::Nothing,
        (Some(_), None) => Write::Clear,
        (Some(prior), Some(next)) if prior.model == next => {
            if now.saturating_sub(prior.reported_at) >= TOUCH_INTERVAL_MS {
                Write::Touch { reported_at: now }
            } else {
                Write::Nothing
            }
        }
        (_, Some(next)) => Write::Set {
            model: next,
            reported_at: now,
            changed_at: now,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(provider: &str, model: &str, version: Option<&str>) -> ConfiguredModel {
        ConfiguredModel {
            provider: provider.into(),
            model: model.into(),
            version: version.map(Into::into),
        }
    }

    #[test]
    fn takes_runners_report_and_the_optional_version() {
        assert_eq!(
            check(Some("anthropic"), Some("claude-haiku-5-5"), None),
            Ok(Some(model("anthropic", "claude-haiku-5-5", None)))
        );
        assert_eq!(
            check(Some("openai"), Some("gpt-6-luna"), Some("2026-11-01")),
            Ok(Some(model("openai", "gpt-6-luna", Some("2026-11-01"))))
        );
        assert_eq!(
            check(Some("anthropic"), Some("a.b_c:d-e"), Some("v1.2_3-4")),
            Ok(Some(model("anthropic", "a.b_c:d-e", Some("v1.2_3-4"))))
        );
        assert_eq!(check(None, None, None), Ok(None));
    }

    #[test]
    fn refuses_a_part_without_what_it_needs() {
        for (p, m, v) in [
            (None, Some("claude-haiku-5-5"), None),
            (None, Some("claude-haiku-5-5"), Some("1")),
            (Some("anthropic"), None, None),
            (Some("anthropic"), None, Some("1")),
            (None, None, Some("1")),
        ] {
            assert_eq!(
                check(p, m, v),
                Err(ConfiguredModelRefusal::Invalid),
                "{p:?} {m:?} {v:?}"
            );
        }
    }

    #[test]
    fn holds_provider_to_the_closed_set() {
        assert_eq!(PROVIDERS, ["anthropic", "openai"]);
        for provider in ["other", "Anthropic", "ANTHROPIC", "anthropic ", "xai", ""] {
            assert_eq!(
                check(Some(provider), Some("m"), None),
                Err(ConfiguredModelRefusal::Invalid),
                "{provider}"
            );
        }
    }

    #[test]
    fn holds_model_and_version_to_their_patterns_and_lengths() {
        let long_model = "m".repeat(MAX_MODEL_CHARS);
        assert!(check(Some("openai"), Some(&long_model), None).is_ok());
        let too_long = "m".repeat(MAX_MODEL_CHARS + 1);
        let long_version = "v".repeat(MAX_VERSION_CHARS);
        assert!(check(Some("openai"), Some("m"), Some(&long_version)).is_ok());
        let version_too_long = "v".repeat(MAX_VERSION_CHARS + 1);
        for bad in [
            "",
            "two words",
            "line\nbreak",
            "tab\there",
            "slash/model",
            "zero\u{200b}width",
            "fullwidth\u{ff41}",
            "<b>",
            too_long.as_str(),
        ] {
            assert_eq!(
                check(Some("openai"), Some(bad), None),
                Err(ConfiguredModelRefusal::Invalid),
                "{bad:?}"
            );
        }
        for bad in ["", "a b", "with:colon", "x\u{0}", version_too_long.as_str()] {
            assert_eq!(
                check(Some("openai"), Some("m"), Some(bad)),
                Err(ConfiguredModelRefusal::Invalid),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn refuses_a_secret_shape_inside_the_pattern() {
        // A failure names the sample by its place, never its text, so no secret-shaped value is ever printed.
        for (at, secret) in [
            "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv",
            "ghp_0123456789abcdefghijABCDEFGHIJ",
            "AKIAIOSFODNN7EXAMPLE",
        ]
        .into_iter()
        .enumerate()
        {
            assert_eq!(
                check(Some("anthropic"), Some(secret), None),
                Err(ConfiguredModelRefusal::Secret),
                "sample {at}"
            );
        }
        assert_eq!(
            check(Some("anthropic"), Some("m"), Some("AKIAIOSFODNN7EXAMPLE")),
            Err(ConfiguredModelRefusal::Secret)
        );
        assert_eq!(
            ConfiguredModelRefusal::Secret.code(),
            "configured_model_secret"
        );
        assert_eq!(ConfiguredModelRefusal::Secret.status(), 422);
        assert_eq!(ConfiguredModelRefusal::Invalid.code(), "invalid_argument");
        assert_eq!(ConfiguredModelRefusal::Invalid.status(), 400);
    }

    #[test]
    fn writes_only_what_changed() {
        let first = model("anthropic", "claude-haiku-5-5", None);
        assert_eq!(decide_write(None, None, 10), Write::Nothing);
        let set = decide_write(None, Some(first.clone()), 1_000);
        assert_eq!(
            set,
            Write::Set {
                model: first.clone(),
                reported_at: 1_000,
                changed_at: 1_000
            }
        );
        assert!(set.records_event());
        let stored = Stored {
            model: first.clone(),
            reported_at: 1_000,
            changed_at: 1_000,
        };
        // The same values within a minute: nothing. After it: only the time, with no event.
        assert_eq!(
            decide_write(
                Some(&stored),
                Some(first.clone()),
                1_000 + TOUCH_INTERVAL_MS - 1
            ),
            Write::Nothing
        );
        let touch = decide_write(
            Some(&stored),
            Some(first.clone()),
            1_000 + TOUCH_INTERVAL_MS,
        );
        assert_eq!(
            touch,
            Write::Touch {
                reported_at: 1_000 + TOUCH_INTERVAL_MS
            }
        );
        assert!(!touch.records_event());
        // A different model or a version where there was none is a change.
        let other = model("openai", "gpt-6-luna", None);
        assert!(matches!(
            decide_write(Some(&stored), Some(other), 2_000),
            Write::Set {
                reported_at: 2_000,
                changed_at: 2_000,
                ..
            }
        ));
        let versioned = model("anthropic", "claude-haiku-5-5", Some("1"));
        assert!(decide_write(Some(&stored), Some(versioned), 2_000).records_event());
        // An empty report clears.
        let clear = decide_write(Some(&stored), None, 2_000);
        assert_eq!(clear, Write::Clear);
        assert!(clear.records_event());
    }
}
