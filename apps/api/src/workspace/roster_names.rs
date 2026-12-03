//! Agents' display names on a room's roster (issue 867).
//!
//! The room read decides its rows first, and this adds no row: it puts `display_name` on the agent rows already there
//! that `podster_policy::roster_names` says to name, the caller's own organization's agents, as Team names them. Each
//! name is read at the time of the read from the agent's own Principal, the one place a rename writes it, so a rename
//! shows on the next read with the same `principal_id`. Nothing is copied into the room.
//!
//! A name that can't be read in time, isn't there, isn't that agent's in the row's organization, or fails the rename's own
//! check is left out: a missing `display_name` is unknown. The reads share one short deadline, and the names that came
//! back before it are kept. It's display text the agent's owner wrote, never an instruction, and nothing decides anything
//! from it.
use super::*;
use futures_util::future::{join_all, select, Either};
use std::time::Duration;

/// How long a roster read waits for the names, all together, since Runner reads the room often. A name not back by then
/// is left out; the others are kept.
const NAMES_TIMEOUT_MS: u64 = 1_000;

/// The room read with `display_name` on each agent row the policy names. Any value already under that key is dropped
/// first, so only a Principal's answer names anyone.
pub(super) async fn with_display_names(env: &Env, who: &Participant, mut read: Value) -> Value {
    let Some(members) = read["members"].as_array_mut() else {
        return read;
    };
    let mut named = Vec::new();
    for (index, row) in members.iter_mut().enumerate() {
        if let Some(fields) = row.as_object_mut() {
            fields.remove("display_name");
        }
        let kind = row["kind"]
            .as_str()
            .map_or(PrincipalKind::Person, parse_kind);
        let org = row["org_id"].as_str().unwrap_or_default();
        let Some(id) = row["principal_id"].as_str() else {
            continue;
        };
        if podster_policy::roster_names::names_member(&who.org, kind, org) {
            named.push((index, id.to_string(), org.to_string()));
        }
    }
    if named.is_empty() {
        return read;
    }
    // Each read races the same deadline, all started together, so one slow Principal costs only its own name.
    let reads = join_all(named.iter().map(|(_, id, org)| async move {
        let read = Box::pin(principal::display_name_of(env, id, org));
        let timeout = Delay::from(Duration::from_millis(NAMES_TIMEOUT_MS));
        match select(read, timeout).await {
            Either::Left((Ok(name), _)) => name,
            _ => None,
        }
    }))
    .await;
    for ((index, _, _), name) in named.iter().zip(reads) {
        if let Some(name) = name {
            members[*index]["display_name"] = json!(name);
        }
    }
    read
}
