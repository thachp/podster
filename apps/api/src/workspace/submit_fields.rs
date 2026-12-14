//! Reading a `submit_task` body (issue 870). Each refusal is `invalid_argument` naming its field and the rule it broke, as
//! `ApiError::invalid_field` writes it, and never anything that was sent: a note or a link is agent content.
use crate::closed_bodies as closed;
use crate::error::ApiError;
use podster_core::field_rules::FieldRule;
use podster_core::{Artifact, Command};
use serde_json::Value;

type R<T> = std::result::Result<T, ApiError>;

/// An optional string: absent and null are none, any other type is refused for `name`.
fn text(body: &Value, key: &str, name: &'static str) -> R<Option<String>> {
    match body.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(ApiError::invalid_field(name, FieldRule::WrongType)),
    }
}

/// A required string, missing or of the wrong type refused for `name`.
fn required(body: &Value, key: &str, name: &'static str) -> R<String> {
    match body.get(key) {
        Some(Value::String(s)) => Ok(s.clone()),
        _ => Err(ApiError::invalid_field(name, FieldRule::Required)),
    }
}

/// One item of a closed list (`closed_bodies`): an object with a field `allowed` doesn't name is refused for `name`. Anything
/// that isn't an object is left to the item's own field checks, which refuse it as before.
fn closed_item<'a>(item: &'a Value, allowed: &[&str], name: &'static str) -> R<&'a Value> {
    match item.as_object() {
        Some(fields) if fields.keys().any(|k| !allowed.contains(&k.as_str())) => {
            Err(ApiError::invalid_field(name, FieldRule::WrongType))
        }
        _ => Ok(item),
    }
}

/// `submit_task`'s command. What the room checks next (files, the pull request) and what `decide` checks (limits, the
/// commit a linked task needs) name their fields the same way.
pub(super) fn parse(b: &Value) -> R<Command> {
    let artifacts = match b.get("artifacts") {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(items)) => items
            .iter()
            .map(|a| {
                let a = closed_item(a, closed::SUBMIT_TASK_ARTIFACT, "artifacts")?;
                Ok(Artifact {
                    uri: required(a, "uri", "artifacts.uri")?,
                    label: required(a, "label", "artifacts.label")?,
                })
            })
            .collect::<R<Vec<_>>>()?,
        Some(_) => return Err(ApiError::invalid_field("artifacts", FieldRule::WrongType)),
    };
    let version = b
        .get("version")
        .and_then(Value::as_u64)
        .ok_or_else(|| ApiError::invalid_field("version", FieldRule::WholeNumber))?;
    Ok(Command::Submit {
        version,
        artifacts,
        note: text(b, "note", "note")?,
        commit_sha: text(b, "commit_sha", "commit_sha")?,
    })
}

/// A submission's `files`, as `(id, label)`: absent or null is none.
pub(super) fn files(b: &Value) -> R<Vec<(&str, Option<String>)>> {
    let items = match b.get("files") {
        None | Some(Value::Null) => return Ok(vec![]),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(ApiError::invalid_field("files", FieldRule::WrongType)),
    };
    items
        .iter()
        .map(|item| {
            let item = closed_item(item, closed::SUBMIT_TASK_FILE, "files")?;
            let id = item["id"]
                .as_str()
                .ok_or_else(|| ApiError::invalid_field("files.id", FieldRule::Required))?;
            Ok((id, text(item, "label", "files.label")?))
        })
        .collect()
}

/// The pull request number a linked task's submission names: a whole number of 1 or more, which it must name.
pub(super) fn pr_number(b: &Value) -> R<i64> {
    match b.get("pr_number") {
        None | Some(Value::Null) => Err(ApiError::invalid_field(
            "pr_number",
            FieldRule::RequiredForLinkedRepository,
        )),
        Some(v) => v
            .as_i64()
            .filter(|number| *number > 0)
            .ok_or_else(|| ApiError::invalid_field("pr_number", FieldRule::PositiveWholeNumber)),
    }
}
