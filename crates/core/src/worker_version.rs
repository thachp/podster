//! The content and outbound Workers' deployed versions, checked against what the owner deployed
//! (`docs/spec/WORKER-VERSION-RECONCILE.md`, ruling 121; the M6 security review's F-3, threat T22). Pure: what the
//! switch, the owner's record and a version ID look like, what one read of a Worker's deployments means, and what that
//! read says against the record. The API's `worker_versions` module sends the reads and keeps the findings; it decides
//! nothing.
//!
//! **A finding, and nothing else.** Nothing here deploys, rolls back, suspends or stops anything: a difference is
//! [`Judgement::Differs`], which operators are told, and a read that fails is [`Judgement::Unread`], which is never
//! counted as a match or as a difference.

/// The deployment's switch, a plain Worker variable: on only when it is exactly `true`. Set in no environment.
pub const SWITCH: &str = "CONTENT_VERSION_CHECK";

/// The content Worker's name on the second account, as `scripts/deploy-content` deploys it. Fixed: never from a client.
pub const CONTENT_WORKER: &str = "podster-content";
/// The outbound Worker's name, as `scripts/deploy-content` deploys it.
pub const OUTBOUND_WORKER: &str = "podster-outbound";
/// The two Workers checked, in the order the owner's record names them.
pub const WORKERS: [&str; 2] = [CONTENT_WORKER, OUTBOUND_WORKER];

/// A Worker's live version isn't the one the owner recorded. Its subject is the Worker's name.
pub const WORKER_VERSION_DIFFERS: &str = "worker_version_differs";
/// A Worker's deployments couldn't be read, or the check can't run for want of a setting. Nothing was decided.
pub const WORKER_VERSION_UNREAD: &str = "worker_version_unread";

/// `worker_version_differs`'s detail when the latest deployment holds no single version at 100 %.
pub const SPLIT: &str = "split";
/// `worker_version_differs`'s detail when the Worker has no deployment at all.
pub const NONE: &str = "none";
/// `worker_version_unread`'s detail for a `401` or a `403`.
pub const REFUSED: &str = "refused";
/// `worker_version_unread`'s detail for an answer that isn't of the shape expected.
pub const UNSHAPED: &str = "unshaped";
/// `worker_version_unread`'s detail for no answer: a timeout, a network failure, a `5xx` or a `429`.
pub const UNAVAILABLE: &str = "unavailable";
/// `worker_version_unread`'s detail, with [`SWITCH`] as its subject, when the switch is on but the account, the token
/// or the record is missing, malformed or, for the token, the same as another second-account token.
pub const MISSING: &str = "missing";

/// Whether the switch, as written, is on: exactly `true`. Unset, `false`, `True` and anything else are off.
pub fn switched_on(written: Option<&str>) -> bool {
    written == Some("true")
}

/// A Worker version ID as Cloudflare gives one: a UUID, 36 characters, lower-case hexadecimal in groups of 8, 4, 4, 4
/// and 12 separated by `-`.
pub fn version_id_form(value: &str) -> bool {
    let groups: Vec<&str> = value.split('-').collect();
    groups.len() == 5
        && groups.iter().zip([8, 4, 4, 4, 12]).all(|(group, length)| {
            group.len() == length
                && group
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
}

/// The owner's record of what `scripts/deploy-content` deployed: `<content version> <outbound version>`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Expected {
    pub content: String,
    pub outbound: String,
}

impl Expected {
    /// The version recorded for one of [`WORKERS`], or `None` for any other name.
    pub fn of(&self, worker: &str) -> Option<&str> {
        match worker {
            CONTENT_WORKER => Some(&self.content),
            OUTBOUND_WORKER => Some(&self.outbound),
            _ => None,
        }
    }
}

/// The record as the owner pasted it: exactly two version IDs, separated by spaces or tabs, with any whitespace around
/// them (a pasted line's newline). Anything else, an empty record, one ID, three or an ID not of [`version_id_form`],
/// is no record.
pub fn expected(record: &str) -> Option<Expected> {
    let mut ids = record.split_ascii_whitespace();
    let (content, outbound) = (ids.next()?, ids.next()?);
    if ids.next().is_some() || !version_id_form(content) || !version_id_form(outbound) {
        return None;
    }
    Some(Expected {
        content: content.to_owned(),
        outbound: outbound.to_owned(),
    })
}

/// One version in a deployment, as the API read it from the answer: its ID and its share of traffic.
#[derive(Clone, Debug, PartialEq)]
pub struct Share {
    pub version_id: String,
    pub percentage: f64,
}

/// One read of a Worker's deployments, as the API saw it.
#[derive(Clone, Debug, PartialEq)]
pub enum Answer {
    /// No answer to read: a timeout, a network failure, or a body longer than any such answer.
    Nothing,
    /// An answer, with its status and, when its body was exactly Cloudflare's envelope with `success: true` and
    /// `result.deployments` a list of deployments each holding a list of versions each with a string `version_id` and a
    /// number `percentage`, those deployments, newest first as Cloudflare lists them. `None` for any other body.
    Status {
        status: u16,
        deployments: Option<Vec<Vec<Share>>>,
    },
}

/// What a Worker serves now, by its latest deployment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Live {
    /// Exactly one version at 100 %.
    Version(String),
    /// No single version at 100 %: a gradual deployment, or anything else.
    Split,
    /// No deployment at all.
    Nothing,
}

/// What the latest deployment serves, or why the read decided nothing: [`REFUSED`] for a `401` or `403`,
/// [`UNAVAILABLE`] for no answer, a `429` or a `5xx`, and [`UNSHAPED`] for any other status, a body not of the shape
/// expected, or a single version at 100 % whose ID isn't of [`version_id_form`].
pub fn live(answer: &Answer) -> Result<Live, &'static str> {
    let Answer::Status {
        status,
        deployments,
    } = answer
    else {
        return Err(UNAVAILABLE);
    };
    match status {
        200 => {}
        401 | 403 => return Err(REFUSED),
        429 | 500..=599 => return Err(UNAVAILABLE),
        _ => return Err(UNSHAPED),
    }
    let Some(deployments) = deployments else {
        return Err(UNSHAPED);
    };
    // The first is the latest, as `scripts/deploy-content` and wrangler take it.
    let Some(latest) = deployments.first() else {
        return Ok(Live::Nothing);
    };
    let whole: Vec<&Share> = latest
        .iter()
        .filter(|share| share.percentage == 100.0)
        .collect();
    match whole.as_slice() {
        [one] if version_id_form(&one.version_id) => Ok(Live::Version(one.version_id.clone())),
        [_] => Err(UNSHAPED),
        _ => Ok(Live::Split),
    }
}

/// What one Worker's read says against the owner's record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Judgement {
    /// The live version is the recorded one.
    Match,
    /// It isn't: the live version's ID, [`SPLIT`] or [`NONE`], for the finding's detail.
    Differs(String),
    /// Nothing was decided: [`REFUSED`], [`UNSHAPED`] or [`UNAVAILABLE`], for the finding's detail.
    Unread(&'static str),
}

/// One Worker's read against the version recorded for it.
pub fn judge(expected: &str, answer: &Answer) -> Judgement {
    match live(answer) {
        Err(detail) => Judgement::Unread(detail),
        Ok(Live::Version(version)) if version == expected => Judgement::Match,
        Ok(Live::Version(version)) => Judgement::Differs(version),
        Ok(Live::Split) => Judgement::Differs(SPLIT.to_owned()),
        Ok(Live::Nothing) => Judgement::Differs(NONE.to_owned()),
    }
}
