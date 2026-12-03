#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Archiving and restoring a task (issue 833, ruling 13): completed tasks only, restore back to Completed, stale reads refused.

use podster_core::task_archive::*;
use podster_core::{CoreError, TaskStatus};
use ArchiveMove::*;

#[test]
fn only_a_completed_task_that_isnt_archived_is_archived() {
    assert_eq!(
        decide_task_archive(Archive, TaskStatus::Completed, false, 4, 4),
        Ok(())
    );
    for status in TaskStatus::ALL {
        if status != TaskStatus::Completed {
            assert_eq!(
                decide_task_archive(Archive, status, false, 4, 4),
                Err(CoreError::InvalidTransition),
                "{status:?}"
            );
        }
    }
    assert_eq!(
        decide_task_archive(Archive, TaskStatus::Completed, true, 4, 4),
        Err(CoreError::InvalidTransition)
    );
}

#[test]
fn only_an_archived_task_is_restored() {
    assert_eq!(
        decide_task_archive(Restore, TaskStatus::Completed, true, 5, 5),
        Ok(())
    );
    assert_eq!(
        decide_task_archive(Restore, TaskStatus::Completed, false, 5, 5),
        Err(CoreError::InvalidTransition)
    );
    for status in TaskStatus::ALL {
        if status != TaskStatus::Completed {
            assert_eq!(
                decide_task_archive(Restore, status, true, 5, 5),
                Err(CoreError::InvalidTransition),
                "{status:?}"
            );
        }
    }
}

#[test]
fn a_stale_version_is_a_conflict_before_anything_else() {
    assert_eq!(
        decide_task_archive(Archive, TaskStatus::Completed, false, 4, 3),
        Err(CoreError::VersionConflict)
    );
    assert_eq!(
        decide_task_archive(Archive, TaskStatus::Open, true, 4, 5),
        Err(CoreError::VersionConflict)
    );
}

#[test]
fn verbs() {
    assert_eq!(ArchiveMove::from_verb("archive"), Some(Archive));
    assert_eq!(ArchiveMove::from_verb("restore"), Some(Restore));
    assert_eq!(ArchiveMove::from_verb("delete"), None);
    assert!(Archive.archives());
    assert!(!Restore.archives());
}
