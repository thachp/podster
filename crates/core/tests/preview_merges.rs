#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Which recorded task merges a room's preview contains: the preview's own commit, GitHub's recorded compare, or every
//! request for the merge after the preview was asked for; anything else is not known.

use podster_core::preview_merges::*;

const PREVIEW: &str = "c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0";
const OTHER: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";

fn preview(seq: Option<i64>) -> PreviewOf<'static> {
    PreviewOf {
        commit_sha: PREVIEW,
        requested_seq: seq,
    }
}

fn merge(sha: &'static str, first: Option<i64>) -> RecordedMerge<'static> {
    RecordedMerge {
        merge_sha: sha,
        first_request_seq: first,
    }
}

#[test]
fn a_compare_says_contains_only_for_behind_or_identical() {
    assert_eq!(
        Compared::from_status(Some("behind")),
        Some(Compared::Contains)
    );
    assert_eq!(
        Compared::from_status(Some("identical")),
        Some(Compared::Contains)
    );
    assert_eq!(Compared::from_status(Some("ahead")), Some(Compared::Lacks));
    assert_eq!(
        Compared::from_status(Some("diverged")),
        Some(Compared::Lacks)
    );
    for other in [None, Some(""), Some("Behind"), Some("unknown")] {
        assert_eq!(Compared::from_status(other), None);
    }
    for compared in [Compared::Contains, Compared::Lacks] {
        assert_eq!(
            Compared::from_stored(Some(compared.stored())),
            Some(compared)
        );
    }
    assert_eq!(Compared::from_stored(Some(2)), None);
    assert_eq!(Compared::from_stored(None), None);
}

#[test]
fn the_previews_own_commit_is_in_it_whatever_else_was_recorded() {
    for compared in [None, Some(Compared::Lacks), Some(Compared::Contains)] {
        assert_eq!(
            merge_place(&preview(Some(10)), &merge(PREVIEW, Some(20)), compared),
            MergePlace::In
        );
    }
}

#[test]
fn a_recorded_compare_decides_an_other_merge() {
    let p = preview(Some(10));
    assert_eq!(
        merge_place(&p, &merge(OTHER, Some(5)), Some(Compared::Contains)),
        MergePlace::In
    );
    assert_eq!(
        merge_place(&p, &merge(OTHER, Some(5)), Some(Compared::Lacks)),
        MergePlace::NotIn
    );
}

#[test]
fn a_merge_first_requested_after_the_preview_was_asked_for_is_not_in_it() {
    let p = preview(Some(10));
    assert_eq!(
        merge_place(&p, &merge(OTHER, Some(11)), None),
        MergePlace::NotIn
    );
    // At or before the preview's own event, or with either missing, nothing is known.
    assert_eq!(
        merge_place(&p, &merge(OTHER, Some(10)), None),
        MergePlace::NotKnown
    );
    assert_eq!(
        merge_place(&p, &merge(OTHER, Some(3)), None),
        MergePlace::NotKnown
    );
    assert_eq!(
        merge_place(&p, &merge(OTHER, None), None),
        MergePlace::NotKnown
    );
    assert_eq!(
        merge_place(&preview(None), &merge(OTHER, Some(11)), None),
        MergePlace::NotKnown
    );
}

#[test]
fn a_commit_that_isnt_a_full_id_is_not_known() {
    let p = preview(Some(10));
    for bad in ["", "abc", "A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1A1"] {
        assert_eq!(
            merge_place(&p, &merge(bad, Some(11)), Some(Compared::Contains)),
            MergePlace::NotKnown
        );
    }
}

#[test]
fn the_job_compares_only_what_isnt_settled_newest_first_capped_before_retries() {
    let p = preview(Some(10));
    let shas: Vec<String> = (0..12).map(|n| format!("{n:040x}")).collect();
    let mut merges: Vec<RecordedMerge> = shas
        .iter()
        .map(|sha| RecordedMerge {
            merge_sha: sha.as_str(),
            first_request_seq: Some(1),
        })
        .collect();
    // The preview's own commit, and one requested after the preview, are settled without GitHub.
    merges[0] = merge(PREVIEW, Some(1));
    merges[1] = RecordedMerge {
        merge_sha: shas[1].as_str(),
        first_request_seq: Some(11),
    };
    let none = vec![false; merges.len()];
    let picked = merges_to_compare(&p, &merges, &none);
    assert_eq!(picked, (2..2 + MAX_MERGE_CHECKS).collect::<Vec<_>>());
    // A retry leaves out what was compared, and never reaches past the first cap's worth.
    let mut done = none.clone();
    done[2] = true;
    done[3] = true;
    assert_eq!(
        merges_to_compare(&p, &merges, &done),
        (4..2 + MAX_MERGE_CHECKS).collect::<Vec<_>>()
    );
}

#[test]
fn compares_fit_inside_an_attempts_reads_and_leave_it_its_time() {
    use podster_core::release::{ATTEMPT_DEADLINE_MS, FETCH_PASSES, TREE_READS};
    use podster_core::release_driver::MAX_ATTEMPT_READS;
    use podster_core::release_tree::MAX_FILES;
    assert_eq!(merge_check_reads(1), MAX_MERGE_CHECKS);
    assert_eq!(merge_check_reads(MAX_FILES as u32), 0);
    assert_eq!(merge_check_reads(MAX_FILES as u32 - 2), 4);
    for files in 0..=MAX_FILES as u32 {
        let total = TREE_READS + files * FETCH_PASSES + merge_check_reads(files) as u32;
        assert!(total <= MAX_ATTEMPT_READS, "{files} files");
    }
    assert!(may_compare(ATTEMPT_DEADLINE_MS));
    assert!(may_compare(MERGE_CHECK_KEEPS_MS + COMPARE_CALL_MS as i64));
    assert!(!may_compare(
        MERGE_CHECK_KEEPS_MS + COMPARE_CALL_MS as i64 - 1
    ));
    assert!(!may_compare(0));
}
