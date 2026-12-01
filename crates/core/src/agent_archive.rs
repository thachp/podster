//! Archiving an agent (issue 783, the architect's ruling 4 of 2026-12-01): what decides whether an archive or a restore may
//! go ahead. Who may is `podster_policy::agent_archive`'s; the agent's own Principal commits the change.
//!
//! An archive hides a disconnected agent from its owner's default list. It's a hide only: it ends and grants nothing, and
//! its inbox, wake, rooms, tasks and history stay as they are. Only a disconnected agent may be archived, as the issue
//! asks: a connected one, or one whose disconnect hasn't finished, stays in the list. A restore puts it back, whatever its
//! connection. Asking for what's already so changes nothing and is answered as it stands, so a retry is harmless.

/// What an archive or a restore asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveCommand {
    Archive,
    Restore,
}

/// The agent as it stands, read from its Principal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ArchiveFacts {
    /// Its disconnect has finished: every room confirmed it.
    pub disconnected: bool,
    /// It's archived now.
    pub archived: bool,
}

/// What to commit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveChange {
    /// Archive it now, with `agent.archived`.
    Archive,
    /// Put it back now, with `agent.restored`.
    Restore,
    /// It's already as asked: nothing to write.
    Unchanged,
}

/// Why it can't go ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ArchiveRefusal {
    /// Only a disconnected agent may be archived.
    NotDisconnected,
}

impl ArchiveRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            ArchiveRefusal::NotDisconnected => "invalid_transition",
        }
    }

    /// The status the API answers with.
    pub fn status(self) -> u16 {
        409
    }
}

/// Whether an archive or restore may go ahead, and what it writes.
pub fn decide_archive(
    command: ArchiveCommand,
    facts: ArchiveFacts,
) -> Result<ArchiveChange, ArchiveRefusal> {
    match command {
        ArchiveCommand::Archive if facts.archived => Ok(ArchiveChange::Unchanged),
        ArchiveCommand::Archive if !facts.disconnected => Err(ArchiveRefusal::NotDisconnected),
        ArchiveCommand::Archive => Ok(ArchiveChange::Archive),
        ArchiveCommand::Restore if facts.archived => Ok(ArchiveChange::Restore),
        ArchiveCommand::Restore => Ok(ArchiveChange::Unchanged),
    }
}

/// Whether a reconnect also puts an archived agent back. An archive is only for a disconnected agent, so a connected one is
/// never left hidden.
pub fn reconnect_restores(archived: bool) -> bool {
    archived
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn facts(disconnected: bool, archived: bool) -> ArchiveFacts {
        ArchiveFacts {
            disconnected,
            archived,
        }
    }

    #[test]
    fn archives_only_a_disconnected_agent() {
        assert_eq!(
            decide_archive(ArchiveCommand::Archive, facts(true, false)),
            Ok(ArchiveChange::Archive)
        );
        let refused = decide_archive(ArchiveCommand::Archive, facts(false, false));
        assert_eq!(refused, Err(ArchiveRefusal::NotDisconnected));
        assert_eq!(ArchiveRefusal::NotDisconnected.code(), "invalid_transition");
        assert_eq!(ArchiveRefusal::NotDisconnected.status(), 409);
    }

    #[test]
    fn archiving_again_changes_nothing() {
        assert_eq!(
            decide_archive(ArchiveCommand::Archive, facts(true, true)),
            Ok(ArchiveChange::Unchanged)
        );
        // Even if it were somehow connected, an archived agent is answered as it stands rather than refused.
        assert_eq!(
            decide_archive(ArchiveCommand::Archive, facts(false, true)),
            Ok(ArchiveChange::Unchanged)
        );
    }

    #[test]
    fn restores_whatever_its_connection() {
        assert_eq!(
            decide_archive(ArchiveCommand::Restore, facts(true, true)),
            Ok(ArchiveChange::Restore)
        );
        assert_eq!(
            decide_archive(ArchiveCommand::Restore, facts(false, true)),
            Ok(ArchiveChange::Restore)
        );
    }

    #[test]
    fn restoring_one_not_archived_changes_nothing() {
        for disconnected in [true, false] {
            assert_eq!(
                decide_archive(ArchiveCommand::Restore, facts(disconnected, false)),
                Ok(ArchiveChange::Unchanged)
            );
        }
    }

    #[test]
    fn a_reconnect_puts_an_archived_agent_back() {
        assert!(reconnect_restores(true));
        assert!(!reconnect_restores(false));
    }
}
