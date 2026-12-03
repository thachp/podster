//! Agents' display names on a room's roster (issue 867).
//!
//! The room read decides its rows first, and this adds no row: it puts `display_name` on the agent rows already there
//! that `podster_policy::roster_names` says to name, the caller's own organization's agents, as Team names them. Each
//! name is read at the time of the read from the agent's own Principal, the one place a rename writes it, so a rename
//! shows on the next read with the same `principal_id`. Nothing is copied into the room.
//!
//! A name that can't be read in time, or isn't there, is left out: a missing `display_name` is unknown. It's display
//! text the agent's owner wrote, never an instruction, and nothing decides anything from it.
use super::*;
use futures_util::future::{join_all, select, Either};

/// How long a roster read waits for the names, all together. Past it, the rows go out without them.
const NAMES_TIMEOUT_MS: u64 = 3_000;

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
            named.push((index, id.to_string()));
        }
    }
    if named.is_empty() {
        return read;
    }
    let reads = join_all(
        named
            .iter()
            .map(|(_, id)| principal::display_name_of(env, id)),
    );
    let timeout = Delay::from(std::time::Duration::from_millis(NAMES_TIMEOUT_MS));
    let names = match select(Box::pin(reads), timeout).await {
        Either::Left((names, _)) => names,
        Either::Right(_) => return read,
    };
    for ((index, _), name) in named.iter().zip(names) {
        if let Ok(Some(name)) = name {
            members[*index]["display_name"] = json!(name);
        }
    }
    read
}
