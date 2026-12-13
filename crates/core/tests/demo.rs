#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]
//! Design and the Demo site (issue 979, docs/spec/DESIGN-DEMO.md): the switch, the `mockup/` boundary, static only, the
//! compare check, revision states, approval through the task's review, current, limits and design references.

use podster_core::demo::*;
use podster_core::preview_build::FetchedFile;
use podster_core::release_tree::{manifest_hash, ContentProblem, EntryKind, TreeEntry};

const SHA: &str = "1111111111111111111111111111111111111111";
const TREE: &str = "2222222222222222222222222222222222222222";

fn file<'a>(path: &'a str, size: u64) -> TreeEntry<'a> {
    TreeEntry {
        path,
        mode: "100644",
        kind: EntryKind::Blob,
        size: Some(size),
        sha: SHA,
    }
}

fn dir(path: &str) -> TreeEntry<'_> {
    TreeEntry {
        path,
        mode: "040000",
        kind: EntryKind::Tree,
        size: None,
        sha: TREE,
    }
}

#[test]
fn design_is_off_by_default_and_locked_off_on_an_existing_repository() {
    assert_eq!(
        Design::of(None, false),
        Design {
            on: false,
            locked: false
        }
    );
    assert_eq!(
        Design::of(Some(true), false),
        Design {
            on: true,
            locked: false
        }
    );
    assert_eq!(
        Design::of(Some(true), true),
        Design {
            on: false,
            locked: true
        }
    );
    assert_eq!(switch(Design::of(None, false), true), Ok(true));
    assert_eq!(switch(Design::of(Some(true), false), true), Ok(false));
    assert_eq!(
        switch(Design::of(Some(true), true), true),
        Err(DesignError::Locked)
    );
    assert_eq!(switch(Design::of(Some(true), true), false), Ok(false));
    assert_eq!(DesignError::Off.code(), "design_off");
    assert_eq!(DesignError::Locked.code(), "design_locked");
}

#[test]
fn off_refuses_what_publishes_and_keeps_takedowns() {
    let off = Design::of(Some(false), false);
    let locked = Design::of(None, true);
    let on = Design::of(Some(true), false);
    let publishing = [
        DemoWrite::Publish,
        DemoWrite::MakeCurrent,
        DemoWrite::SetAccess,
        DemoWrite::GiveGrant,
        DemoWrite::LinkReference,
        DemoWrite::RequestHostname,
        DemoWrite::CheckHostname,
    ];
    let takedowns = [
        DemoWrite::Retire,
        DemoWrite::MakeRoomOnly,
        DemoWrite::TakeGrant,
        DemoWrite::UnlinkReference,
        DemoWrite::RemoveHostname,
    ];
    for write in publishing {
        assert_eq!(check_write(off, write), Err(DesignError::Off), "{write:?}");
        assert_eq!(
            check_write(locked, write),
            Err(DesignError::Locked),
            "{write:?}"
        );
        assert_eq!(check_write(on, write), Ok(()), "{write:?}");
        assert!(!write.is_takedown());
    }
    for write in takedowns {
        assert_eq!(check_write(off, write), Ok(()), "{write:?}");
        assert_eq!(check_write(locked, write), Ok(()), "{write:?}");
    }
}

#[test]
fn ship_never_gates_design() {
    // No line of code in the Demo's rules names Ship's module, so no Demo check can read Ship's switch.
    let source = include_str!("../src/demo.rs");
    let code: Vec<&str> = source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
        .collect();
    for line in code {
        assert!(!line.contains("ship"), "{line}");
        assert!(!line.contains("Ship"), "{line}");
    }
}

#[test]
fn the_upload_is_the_demo_namespace_and_label_kind_with_nothing_bound() {
    assert_eq!(DEMO_UPLOAD.namespace, Namespace::Demo);
    assert_ne!(DEMO_UPLOAD.namespace, Namespace::Preview);
    assert_ne!(DEMO_UPLOAD.namespace, Namespace::Production);
    assert_eq!(DEMO_UPLOAD.label_kind, "demo");
    assert_eq!(
        DEMO_UPLOAD,
        DemoUpload {
            namespace: Namespace::Demo,
            label_kind: "demo",
            bindings: false,
            modules: false
        }
    );
    // And no line of code names another namespace's label kind or a store.
    let source = include_str!("../src/demo.rs");
    for line in source
        .lines()
        .filter(|line| !line.trim_start().starts_with("//"))
    {
        assert!(
            !line.contains("\"preview\"") && !line.contains("\"production\""),
            "{line}"
        );
        assert!(!line.to_lowercase().contains("store"), "{line}");
    }
}

#[test]
fn only_the_mockup_directory_is_read() {
    assert_eq!(MOCKUP_DIRECTORY, "mockup");
    let top = [
        dir("site"),
        dir("src"),
        file("README.md", 10),
        dir("mockup"),
    ];
    assert_eq!(mockup_directory(&top), Ok(TREE));
    assert_eq!(
        mockup_directory(&[dir("site"), dir("Mockup")]),
        Err(DemoProblem::MockupMissing)
    );
    assert_eq!(
        mockup_directory(&[file("mockup", 3)]),
        Err(DemoProblem::MockupNotDirectory)
    );
    let link = TreeEntry {
        path: "mockup",
        mode: "120000",
        kind: EntryKind::Blob,
        size: Some(5),
        sha: SHA,
    };
    assert_eq!(
        mockup_directory(&[link]),
        Err(DemoProblem::MockupNotDirectory)
    );
    let submodule = TreeEntry {
        path: "mockup",
        mode: "160000",
        kind: EntryKind::Commit,
        size: None,
        sha: SHA,
    };
    assert_eq!(
        mockup_directory(&[submodule]),
        Err(DemoProblem::MockupNotDirectory)
    );
    assert_eq!(DemoProblem::MockupMissing.code(), "demo_mockup_missing");
}

#[test]
fn a_static_mockup_is_planned_whole() {
    let plan = plan_mockup(
        &[
            file("index.html", 100),
            dir("css"),
            file("css/app.css", 50),
            file("app.js", 20),
        ],
        false,
    )
    .unwrap();
    assert_eq!(
        plan.files
            .iter()
            .map(|f| f.path.as_str())
            .collect::<Vec<_>>(),
        ["app.js", "css/app.css", "index.html"]
    );
    assert_eq!(plan.total_bytes, 170);
}

#[test]
fn code_is_refused_never_served_as_code() {
    for entries in [
        vec![file("index.html", 1), file("podster-app.json", 20)],
        vec![
            file("index.html", 1),
            dir("worker"),
            file("worker/index.js", 20),
        ],
        vec![
            file("index.html", 1),
            file("podster-app.json", 20),
            dir("worker"),
            file("worker/index.js", 20),
        ],
    ] {
        assert_eq!(
            plan_mockup(&entries, false),
            Err(vec![DemoProblem::CodeRefused]),
            "{entries:?}"
        );
    }
    assert_eq!(DemoProblem::CodeRefused.code(), "demo_code_refused");
}

#[test]
fn the_release_trees_refusals_and_limits_apply_unchanged() {
    let refused = |entries: Vec<TreeEntry>| plan_mockup(&entries, false).unwrap_err();
    assert_eq!(
        refused(vec![file("_worker.js", 1)])[0].code(),
        "release_refused_name"
    );
    assert_eq!(
        refused(vec![file("a/_headers", 1)])[0].code(),
        "release_refused_name"
    );
    let link = TreeEntry {
        path: "x",
        mode: "120000",
        kind: EntryKind::Blob,
        size: Some(1),
        sha: SHA,
    };
    assert_eq!(
        refused(vec![file("index.html", 1), link]),
        vec![DemoProblem::Content(ContentProblem::Symlink("x".into()))]
    );
    let module = TreeEntry {
        path: "lib",
        mode: "160000",
        kind: EntryKind::Commit,
        size: None,
        sha: SHA,
    };
    assert_eq!(refused(vec![module])[0].code(), "release_submodule");
    assert_eq!(
        refused(vec![file("big.bin", 5_000_001)])[0].code(),
        "release_file_too_large"
    );
    assert_eq!(refused(vec![])[0].code(), "release_empty");
    assert_eq!(
        plan_mockup(&[file("index.html", 1)], true).unwrap_err()[0].code(),
        "release_tree_too_large"
    );
    let names: Vec<String> = (0..301).map(|n| format!("f{n}.html")).collect();
    let many: Vec<TreeEntry> = names.iter().map(|n| file(n, 1)).collect();
    assert!(plan_mockup(&many, false)
        .unwrap_err()
        .iter()
        .any(|p| p.code() == "release_too_many_files"));
}

#[test]
fn a_drafts_commit_changes_only_mockup() {
    let f = |filename| ComparedFile {
        filename,
        previous_filename: None,
    };
    // An identical compare lists nothing, and changes nothing outside mockup/.
    assert_eq!(check_compare(&[], 0), Ok(()));
    // A compare that isn't identical but lists nothing isn't whole: refused, never read as "nothing outside".
    assert_eq!(check_compare(&[], 1), Err(DemoProblem::CompareTooLarge));
    assert_eq!(check_compare(&[], 7), Err(DemoProblem::CompareTooLarge));
    assert_eq!(
        check_compare(&[f("mockup/index.html"), f("mockup/css/a.css")], 1),
        Ok(())
    );
    assert_eq!(
        check_compare(&[f("mockup/index.html"), f("src/app.ts")], 1),
        Err(DemoProblem::PathOutside)
    );
    for outside in [
        "Mockup/index.html",
        "mockup",
        "mockup/",
        "mockups/x.html",
        "mockup/../src/a.ts",
        "mockup//a",
        "./mockup/a",
        "site/index.html",
    ] {
        assert_eq!(
            check_compare(&[f(outside)], 1),
            Err(DemoProblem::PathOutside),
            "{outside}"
        );
    }
    // A rename counts by both its names: moving a file out of, or into, mockup/ changes something outside it.
    let moved_in = ComparedFile {
        filename: "mockup/a.html",
        previous_filename: Some("src/a.html"),
    };
    let moved_out = ComparedFile {
        filename: "src/a.html",
        previous_filename: Some("mockup/a.html"),
    };
    let moved_within = ComparedFile {
        filename: "mockup/b.html",
        previous_filename: Some("mockup/a.html"),
    };
    assert_eq!(check_compare(&[moved_in], 1), Err(DemoProblem::PathOutside));
    assert_eq!(
        check_compare(&[moved_out], 1),
        Err(DemoProblem::PathOutside)
    );
    assert_eq!(check_compare(&[moved_within], 1), Ok(()));
    assert_eq!(DemoProblem::PathOutside.code(), "demo_path_outside");
}

#[test]
fn a_compare_that_isnt_whole_is_refused_never_guessed() {
    let names: Vec<String> = (0..MAX_COMPARE_FILES)
        .map(|n| format!("mockup/{n}.html"))
        .collect();
    let full: Vec<ComparedFile> = names
        .iter()
        .map(|n| ComparedFile {
            filename: n,
            previous_filename: None,
        })
        .collect();
    assert_eq!(check_compare(&full, 1), Err(DemoProblem::CompareTooLarge));
    assert_eq!(check_compare(&full[..299], 1), Ok(()));
    assert_eq!(
        DemoProblem::CompareTooLarge.code(),
        "demo_compare_too_large"
    );
}

#[test]
fn the_build_id_is_the_preview_formula_over_the_static_path() {
    let hash = |hex: &str| manifest_hash(hex).unwrap();
    let (a, b) = ("a".repeat(64), "b".repeat(64));
    let index = hash(&a);
    let css = hash(&b);
    let fetched = [
        FetchedFile {
            path: "index.html",
            manifest_hash: &index,
            sha256: &a,
        },
        FetchedFile {
            path: "app.css",
            manifest_hash: &css,
            sha256: &b,
        },
    ];
    let id = demo_build_id(SHA, TREE, &fetched).unwrap();
    assert!(id.starts_with("bld_") && id.len() == 36);
    // The same files in another order are the same build; another commit or tree is another.
    let swapped = [fetched[1], fetched[0]];
    assert_eq!(demo_build_id(SHA, TREE, &swapped).unwrap(), id);
    assert_ne!(demo_build_id(&"3".repeat(40), TREE, &fetched).unwrap(), id);
    assert_ne!(demo_build_id(SHA, &"4".repeat(40), &fetched).unwrap(), id);
    assert_eq!(current_build_check(&id, &id), Ok(()));
    assert_eq!(
        current_build_check(&id, &demo_build_id(SHA, &"4".repeat(40), &fetched).unwrap()),
        Err(DemoProblem::BuildMismatch)
    );
    assert_eq!(DemoProblem::BuildMismatch.code(), "build_mismatch");
}

#[test]
fn revision_states_read_back_and_unknown_ones_are_none() {
    assert_eq!(
        RevisionState::ALL.map(RevisionState::as_str),
        [
            "requested",
            "uploading",
            "served",
            "approved",
            "failed",
            "retired"
        ]
    );
    for state in RevisionState::ALL {
        assert_eq!(RevisionState::parse(state.as_str()), Some(state));
    }
    assert_eq!(RevisionState::parse("live"), None);
    assert_eq!(RevisionState::parse("Served"), None);
    assert_eq!(RevisionSource::parse("draft"), Some(RevisionSource::Draft));
    assert_eq!(
        RevisionSource::parse("default_branch"),
        Some(RevisionSource::DefaultBranch)
    );
    assert_eq!(RevisionSource::parse("main"), None);
    assert!(is_revision_id(&format!("drv_{}", "ab".repeat(16))));
    for bad in [
        "drv_",
        "drv_AB",
        &format!("drv_{}", "AB".repeat(16)),
        &format!("rel_{}", "ab".repeat(16)),
        &format!("drv_{}", "ab".repeat(17)),
    ] {
        assert!(!is_revision_id(bad), "{bad}");
    }
}

#[test]
fn the_job_moves_a_revision_from_asked_to_served_or_failed() {
    assert_eq!(
        start_upload(RevisionState::Requested),
        Ok(RevisionState::Uploading)
    );
    assert_eq!(
        start_upload(RevisionState::Served),
        Err(DemoError::InvalidTransition)
    );
    assert_eq!(
        served(RevisionState::Uploading, RevisionSource::Draft, 1_000),
        Ok((RevisionState::Served, Some(1_000 + DRAFT_LIFETIME_MS)))
    );
    assert_eq!(
        served(
            RevisionState::Uploading,
            RevisionSource::DefaultBranch,
            1_000
        ),
        Ok((RevisionState::Served, None))
    );
    assert_eq!(
        served(RevisionState::Requested, RevisionSource::Draft, 1),
        Err(DemoError::InvalidTransition)
    );
    assert_eq!(failed(RevisionState::Requested), Ok(RevisionState::Failed));
    assert_eq!(failed(RevisionState::Uploading), Ok(RevisionState::Failed));
    assert_eq!(
        failed(RevisionState::Served),
        Err(DemoError::InvalidTransition)
    );
    assert_eq!(DRAFT_LIFETIME_MS, 30 * 86_400_000);
    assert!(draft_expired(RevisionState::Served, Some(10), 10));
    assert!(!draft_expired(RevisionState::Served, Some(10), 9));
    assert!(!draft_expired(RevisionState::Approved, Some(10), 99));
    assert!(!draft_expired(RevisionState::Served, None, 99));
}

#[test]
fn only_the_tasks_review_approves_the_draft_its_submission_built() {
    let r = |id, commit_sha, state, served_at| TaskRevision {
        id,
        task_id: Some("tsk_design"),
        commit_sha,
        source: RevisionSource::Draft,
        state,
        served_at,
    };
    let (one, two) = ("a".repeat(40), "b".repeat(40));
    let revisions = [
        r("drv_old", &one, RevisionState::Served, Some(1)),
        r("drv_new", &one, RevisionState::Served, Some(5)),
        r("drv_other", &two, RevisionState::Served, Some(9)),
        r("drv_failed", &one, RevisionState::Failed, None),
    ];
    assert_eq!(
        approved_by_verify(&revisions, "tsk_design", Some(&one)),
        Some("drv_new")
    );
    assert_eq!(
        approved_by_verify(&revisions, "tsk_design", Some(&two)),
        Some("drv_other")
    );
    assert_eq!(
        approved_by_verify(&revisions, "tsk_design", Some(&"c".repeat(40))),
        None
    );
    assert_eq!(approved_by_verify(&revisions, "tsk_design", None), None);
    // Only a served draft: one asked, uploading, failed, retired or of the default branch isn't approved by a review.
    for state in [
        RevisionState::Requested,
        RevisionState::Uploading,
        RevisionState::Failed,
        RevisionState::Retired,
        RevisionState::Approved,
    ] {
        assert_eq!(
            approved_by_verify(
                &[r("drv_x", &one, state, Some(1))],
                "tsk_design",
                Some(&one)
            ),
            None,
            "{state:?}"
        );
    }
    let main = TaskRevision {
        id: "drv_main",
        task_id: None,
        commit_sha: &one,
        source: RevisionSource::DefaultBranch,
        state: RevisionState::Served,
        served_at: Some(1),
    };
    assert_eq!(approved_by_verify(&[main], "tsk_design", Some(&one)), None);
    // Another task's served draft at the same commit is never approved by this task's review.
    let other_task = TaskRevision {
        id: "drv_theirs",
        task_id: Some("tsk_other"),
        commit_sha: &one,
        source: RevisionSource::Draft,
        state: RevisionState::Served,
        served_at: Some(99),
    };
    assert_eq!(
        approved_by_verify(&[other_task], "tsk_design", Some(&one)),
        None
    );
    assert_eq!(
        approved_by_verify(&[other_task, revisions[1]], "tsk_design", Some(&one)),
        Some("drv_new")
    );
    assert_eq!(
        approved_by_verify(&[other_task], "tsk_other", Some(&one)),
        Some("drv_theirs")
    );
}

#[test]
fn only_an_approved_or_default_branch_revision_may_be_current() {
    assert_eq!(
        may_be_current(RevisionSource::Draft, RevisionState::Approved),
        Ok(())
    );
    assert_eq!(
        may_be_current(RevisionSource::DefaultBranch, RevisionState::Served),
        Ok(())
    );
    for state in [
        RevisionState::Requested,
        RevisionState::Uploading,
        RevisionState::Served,
        RevisionState::Failed,
        RevisionState::Retired,
    ] {
        assert_eq!(
            may_be_current(RevisionSource::Draft, state),
            Err(DemoError::InvalidTransition),
            "{state:?}"
        );
    }
    for state in [
        RevisionState::Requested,
        RevisionState::Uploading,
        RevisionState::Failed,
        RevisionState::Retired,
    ] {
        assert_eq!(
            may_be_current(RevisionSource::DefaultBranch, state),
            Err(DemoError::InvalidTransition),
            "{state:?}"
        );
    }
}

#[test]
fn retiring_needs_a_serving_revision_no_task_names() {
    assert_eq!(
        retire(RevisionState::Served, false),
        Ok(RevisionState::Retired)
    );
    assert_eq!(
        retire(RevisionState::Approved, false),
        Ok(RevisionState::Retired)
    );
    assert_eq!(
        retire(RevisionState::Approved, true),
        Err(DemoError::Referenced)
    );
    for state in [
        RevisionState::Requested,
        RevisionState::Uploading,
        RevisionState::Failed,
        RevisionState::Retired,
    ] {
        assert_eq!(
            retire(state, false),
            Err(DemoError::InvalidTransition),
            "{state:?}"
        );
    }
    assert_eq!(DemoError::Referenced.code(), "demo_revision_referenced");
}

#[test]
fn the_rooms_limits() {
    let commit = "a".repeat(40);
    assert_eq!(MAX_PUBLISHES_PER_DAY, 20);
    assert_eq!(MAX_REVISIONS, 100);
    assert_eq!(
        check_publish(
            &commit,
            PublishCounts {
                today: 19,
                kept: 99
            }
        ),
        Ok(())
    );
    assert_eq!(
        check_publish(&commit, PublishCounts { today: 20, kept: 0 }),
        Err(DemoError::Limit)
    );
    assert_eq!(
        check_publish(
            &commit,
            PublishCounts {
                today: 0,
                kept: 100
            }
        ),
        Err(DemoError::RevisionsFull)
    );
    assert_eq!(
        check_publish("abc", PublishCounts { today: 0, kept: 0 }),
        Err(DemoError::InvalidArgument)
    );
    assert_eq!(
        check_publish(&"A".repeat(40), PublishCounts { today: 0, kept: 0 }),
        Err(DemoError::InvalidArgument)
    );
    // Only a 40-character SHA-1, as the room's column check and the contract's pattern hold: a 64-character SHA-256
    // commit ID is refused here, though a repository may use one.
    assert_eq!(
        check_publish(&"a".repeat(64), PublishCounts { today: 0, kept: 0 }),
        Err(DemoError::InvalidArgument)
    );
    assert_eq!(
        check_publish(&"a".repeat(39), PublishCounts { today: 0, kept: 0 }),
        Err(DemoError::InvalidArgument)
    );
    assert!(is_revision_commit(&"0123456789abcdef".repeat(3)[..40]));
    assert!(!is_revision_commit(&format!("{}g", "a".repeat(39))));
    assert_eq!(DemoError::Limit.code(), "demo_limit");
    assert_eq!(DemoError::RevisionsFull.code(), "demo_revisions_full");
    // Failed and retired revisions hold no script, so they aren't kept.
    let kept: Vec<_> = RevisionState::ALL
        .into_iter()
        .filter(|s| s.is_kept())
        .collect();
    assert_eq!(
        kept,
        [
            RevisionState::Requested,
            RevisionState::Uploading,
            RevisionState::Served,
            RevisionState::Approved
        ]
    );
}

#[test]
fn a_task_names_up_to_five_approved_revisions() {
    let id = |n: u8| format!("drv_{}", format!("{n:02x}").repeat(16));
    let ids: Vec<String> = (1..=6).map(id).collect();
    let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let approved = |_: &str| RefTarget::Known(RevisionState::Approved);
    assert_eq!(check_design_refs(&[], approved), Ok(()));
    assert_eq!(check_design_refs(&refs[..5], approved), Ok(()));
    assert_eq!(
        check_design_refs(&refs, approved),
        Err(DemoError::InvalidArgument)
    );
    assert_eq!(
        check_design_refs(&[refs[0], refs[0]], approved),
        Err(DemoError::InvalidArgument)
    );
    assert_eq!(
        check_design_refs(&["drv_x"], approved),
        Err(DemoError::InvalidArgument)
    );
    assert_eq!(
        check_design_refs(&refs[..1], |_| RefTarget::Unknown),
        Err(DemoError::NotFound)
    );
    for state in [
        RevisionState::Served,
        RevisionState::Retired,
        RevisionState::Failed,
        RevisionState::Requested,
    ] {
        assert_eq!(
            check_design_refs(&refs[..1], |_| RefTarget::Known(state)),
            Err(DemoError::InvalidArgument),
            "{state:?}"
        );
    }
    assert_eq!(MAX_DESIGN_REFS, 5);
    assert_eq!(DemoError::NotFound.code(), "demo_not_found");
    // References kept that the caller can't see count toward the 5, with their own code (PR 1094's review).
    assert_eq!(check_design_ref_room(0, 5), Ok(()));
    assert_eq!(check_design_ref_room(4, 1), Ok(()));
    assert_eq!(check_design_ref_room(5, 0), Ok(()));
    assert_eq!(check_design_ref_room(5, 1), Err(DemoError::RefsFull));
    assert_eq!(check_design_ref_room(1, 5), Err(DemoError::RefsFull));
    assert_eq!(DemoError::RefsFull.code(), "design_refs_full");
    // A served revision of the default branch may be named, as it may be current; any other of its states may not.
    assert_eq!(
        check_design_refs(&refs[..1], |_| RefTarget::DefaultBranch(
            RevisionState::Served
        )),
        Ok(())
    );
    for state in [
        RevisionState::Requested,
        RevisionState::Uploading,
        RevisionState::Failed,
        RevisionState::Retired,
    ] {
        assert_eq!(
            check_design_refs(&refs[..1], |_| RefTarget::DefaultBranch(state)),
            Err(DemoError::InvalidArgument),
            "{state:?}"
        );
    }
}

#[test]
fn a_default_branch_revision_must_be_on_the_default_branch() {
    // GitHub's compare of the default branch's head with the commit: identical (the head) or behind (the head contains
    // it) is on the branch; anything else, an unmerged commit, is refused.
    assert_eq!(
        check_default_branch_commit(CompareStatus::parse("identical")),
        Ok(())
    );
    assert_eq!(
        check_default_branch_commit(CompareStatus::parse("behind")),
        Ok(())
    );
    for status in ["ahead", "diverged", "Behind", "", "unknown"] {
        assert_eq!(
            check_default_branch_commit(CompareStatus::parse(status)),
            Err(DemoProblem::NotOnDefaultBranch),
            "{status}"
        );
    }
    assert_eq!(CompareStatus::parse("ahead"), CompareStatus::Ahead);
    assert_eq!(CompareStatus::parse("diverged"), CompareStatus::Diverged);
    assert_eq!(CompareStatus::parse("Behind"), CompareStatus::Other);
    assert_eq!(
        DemoProblem::NotOnDefaultBranch.code(),
        "demo_not_on_default_branch"
    );
}

#[test]
fn demo_scripts_entries_and_markers_have_their_own_forms() {
    let id = format!("drv_{}", "ab".repeat(16));
    let script = demo_script_name("dsgdraft", &id).unwrap();
    assert_eq!(script, format!("dsgdraft.{id}"));
    assert!(script.len() <= 63);
    assert_eq!(demo_script_owner(&script), Some(("dsgdraft", id.as_str())));
    // A release's script is never a Demo's, nor a malformed name.
    let release = format!("dsgdraft.rel_{}", "ab".repeat(16));
    assert_eq!(demo_script_owner(&release), None);
    for bad in [
        "dsgdraft",
        "Bad.drv_x",
        &format!("a.b.{id}"),
        &format!("UPPER.{id}"),
    ] {
        assert_eq!(demo_script_owner(bad), None, "{bad}");
    }
    assert_eq!(demo_script_name("Bad-Label", &id), None);
    assert_eq!(demo_script_name("dsgdraft", "drv_x"), None);

    // The entry: the mark, the gate, the room's gate ID, the epoch, the script, read back exactly; nothing else reads
    // as one.
    let gid = demo_gate_id("ws_room").unwrap();
    let room = demo_entry_value(DemoGate::Room, &gid, 0, &script).unwrap();
    assert_eq!(room, format!("demo:room:{gid}:0:{script}"));
    let open = demo_entry_value(DemoGate::Open, &gid, 7, &script).unwrap();
    assert_eq!(
        demo_entry_script(&open),
        Some(DemoEntry {
            gate: DemoGate::Open,
            gate_id: &gid,
            epoch: 7,
            script: &script
        })
    );
    assert_eq!(
        demo_entry_script(&room).map(|e| e.gate),
        Some(DemoGate::Room)
    );
    assert_eq!(demo_entry_value(DemoGate::Room, &gid, 0, &release), None);
    for bad_gate in [
        "",
        "pvw_1",
        "pvs_0123456789abcdef0123456789abcdef",
        "pvw_0123456789ABCDEF0123456789abcdef",
    ] {
        assert_eq!(
            demo_entry_value(DemoGate::Room, bad_gate, 0, &script),
            None,
            "{bad_gate}"
        );
    }
    assert_eq!(
        demo_entry_value(
            DemoGate::Room,
            &gid,
            podster_core::preview::MAX_ACCESS_EPOCH + 1,
            &script
        ),
        None
    );
    for bad in [
        script.clone(),
        format!("demo:room:0:{script}"),
        format!("demo:room:{gid}:0:{release}"),
        format!("demo:other:{gid}:0:{script}"),
        format!("demo:room:{gid}:01:{script}"),
        format!("demo:room:{gid}:-1:{script}"),
        format!("demo:room:0:{gid}:{script}"),
        format!("demo:demo:room:{gid}:0:{script}"),
        format!("preview:{gid}:0:{script}"),
        format!("code:demo:room:{gid}:0:{script}"),
    ] {
        assert_eq!(demo_entry_script(&bad), None, "{bad}");
    }
    // A draft's host is always gated, whatever the Demo's access; another's follows it.
    assert_eq!(DemoGate::for_revision(true, true), DemoGate::Room);
    assert_eq!(DemoGate::for_revision(false, true), DemoGate::Open);
    assert_eq!(DemoGate::for_revision(false, false), DemoGate::Room);

    let commit = "a".repeat(40);
    assert_eq!(
        demo_marker_body(&id, &commit).unwrap(),
        format!("{{\"demo_revision\":\"{id}\",\"commit\":\"{commit}\"}}\n")
    );
    assert_eq!(demo_marker_body("drv_x", &commit), None);
    assert_eq!(demo_marker_body(&id, "abc"), None);
}

#[test]
fn the_jobs_tries_back_off_to_an_hour() {
    assert_eq!(job_backoff_ms(0), 30_000);
    assert_eq!(job_backoff_ms(1), 60_000);
    assert_eq!(job_backoff_ms(6), 1_920_000);
    assert_eq!(job_backoff_ms(7), 3_600_000);
    assert_eq!(job_backoff_ms(40), 3_600_000);
    assert_eq!(job_backoff_ms(-3), 30_000);
    assert_eq!(MAX_JOB_ATTEMPTS, 12);
    for (problem, code) in [
        (DemoProblem::CommitUnreadable, "demo_commit_unreadable"),
        (DemoProblem::LabelTaken, "demo_label_taken"),
        (DemoProblem::FileMismatch, "demo_file_mismatch"),
        (DemoProblem::Unavailable, "demo_upload_unavailable"),
    ] {
        assert_eq!(problem.code(), code);
    }
}

#[test]
fn the_demo_namespace_is_never_productions_or_the_previews() {
    assert!(!demo_namespace_allowed(
        "podster-apps",
        "podster-apps",
        None
    ));
    assert!(!demo_namespace_allowed(
        "podster-previews",
        "podster-apps",
        Some("podster-previews")
    ));
    assert!(!demo_namespace_allowed("", "podster-apps", None));
    // An empty or malformed previews setting names no namespace, so a distinct Demo name stands.
    for previews in [None, Some(""), Some("Not A Name"), Some("podster-previews")] {
        assert!(
            demo_namespace_allowed("podster-demos", "podster-apps", previews),
            "{previews:?}"
        );
    }
}

/// The room's Demo gate ID: fixed vectors, the slot ID's form, one for each room, and nothing for no room.
#[test]
fn the_demo_gate_id_is_derived_from_the_room_alone() {
    assert_eq!(DEMO_GATE_DOMAIN, "podster-demo-gate/v1:");
    assert_eq!(
        demo_gate_id("wks_0123456789abcdef0123456789abcdef").as_deref(),
        Some("pvw_3412a3d64241af7f3bce1cad94611468")
    );
    assert_eq!(
        demo_gate_id("a").as_deref(),
        Some("pvw_8cad9c4ea81bb6a617fa72afaa6eb78b")
    );
    assert_eq!(demo_gate_id(""), None);
    let one = demo_gate_id("ws_one").unwrap();
    assert!(podster_core::preview::is_slot_id(&one));
    assert_eq!(demo_gate_id("ws_one").unwrap(), one);
    assert_ne!(demo_gate_id("ws_two").unwrap(), one);
}

/// An operator's suspension holds every write that may serve, and leaves takedowns and grants alone.
#[test]
fn a_suspension_holds_every_write_that_may_serve() {
    let all = [
        DemoWrite::Publish,
        DemoWrite::MakeCurrent,
        DemoWrite::SetAccess,
        DemoWrite::MakeRoomOnly,
        DemoWrite::GiveGrant,
        DemoWrite::TakeGrant,
        DemoWrite::Retire,
        DemoWrite::LinkReference,
        DemoWrite::UnlinkReference,
        DemoWrite::RequestHostname,
        DemoWrite::CheckHostname,
        DemoWrite::RemoveHostname,
    ];
    for write in all {
        assert_eq!(check_suspension(write, false, false), Ok(()), "{write:?}");
        let held = write.may_serve();
        assert_eq!(
            held,
            !write.is_takedown()
                && !matches!(write, DemoWrite::GiveGrant | DemoWrite::LinkReference),
            "{write:?}"
        );
        assert_eq!(
            check_suspension(write, true, false).is_err(),
            held,
            "{write:?}"
        );
        assert_eq!(
            check_suspension(write, false, true).is_err(),
            held,
            "{write:?}"
        );
    }
    assert_eq!(
        check_suspension(DemoWrite::Publish, true, true).map_err(DemoSuspension::code),
        Err("public_surface_suspended")
    );
    assert_eq!(
        check_suspension(DemoWrite::MakeCurrent, false, true).map_err(DemoSuspension::code),
        Err("app_suspended")
    );
    assert!(serving_held(true, false) && serving_held(false, true) && !serving_held(false, false));
}

/// **A custom Demo hostname serves exactly what the main host serves** (slice G6): the same gate, gate ID, epoch and
/// current script, in the custom form for its own name; nothing while routing hasn't opened it, while an operator holds
/// the room down, or while no revision is current.
#[test]
fn a_custom_demo_host_follows_the_main_host_and_nothing_else() {
    let gate = "pvw_0123456789abcdef0123456789abcdef";
    let script = "k3v9q2.drv_0123456789abcdef0123456789abcdef";
    let host = "demo.example.com";
    let base = DemoCustomHost {
        host,
        open: true,
        held: false,
        public: false,
        gate_id: gate,
        epoch: 4,
        current_script: Some(script),
    };
    let room = demo_custom_host_entry(&base).expect("an open host with a current revision serves");
    assert_eq!(room, format!("demo:room:{gate}:4:{script}@{host}"));
    assert_eq!(
        demo_custom_entry_script(host, &room).map(|entry| (entry.gate, entry.epoch, entry.script)),
        Some((DemoGate::Room, 4, script))
    );
    // Public: open, as the main host is; the epoch follows the room's.
    let open = demo_custom_host_entry(&DemoCustomHost {
        public: true,
        epoch: 9,
        ..base
    });
    assert_eq!(open, Some(format!("demo:open:{gate}:9:{script}@{host}")));
    // Each reason to take it down takes it down.
    for down in [
        DemoCustomHost {
            open: false,
            ..base
        },
        DemoCustomHost { held: true, ..base },
        DemoCustomHost {
            current_script: None,
            ..base
        },
        DemoCustomHost {
            host: "Demo.example.com",
            ..base
        },
        DemoCustomHost {
            gate_id: "",
            ..base
        },
        DemoCustomHost {
            current_script: Some("k3v9q2.rel_0123456789abcdef0123456789abcdef"),
            ..base
        },
    ] {
        assert_eq!(demo_custom_host_entry(&down), None, "{down:?}");
    }
    // Never readable as another host's, nor as a default Demo host's.
    assert_eq!(demo_custom_entry_script("other.example.com", &room), None);
    assert_eq!(demo_entry_script(&room), None);
}

/// Only a narrowing write skips the hostname object's check (the security review of PR 1080, M1): the same script and
/// gate ID going Room only, or staying Room only at an epoch no lower. A first write, a new script, going open, an epoch
/// fall or another room's gate ID may serve more.
#[test]
fn only_a_narrowing_custom_demo_write_skips_the_object() {
    let host = "demo.example.com";
    let gate = "pvw_0123456789abcdef0123456789abcdef";
    let other_gate = "pvw_fedcba9876543210fedcba9876543210";
    let a = "k3v9q2.drv_0123456789abcdef0123456789abcdef";
    let b = "k3v9q2.drv_fedcba9876543210fedcba9876543210";
    let entry = |g: DemoGate, id: &str, epoch: u64, script: &str| {
        demo_custom_entry_value(g, id, epoch, script, host).expect("an entry")
    };
    let open4 = entry(DemoGate::Open, gate, 4, a);
    let room4 = entry(DemoGate::Room, gate, 4, a);
    let room5 = entry(DemoGate::Room, gate, 5, a);
    assert!(demo_custom_write_narrows(host, Some(&open4), &room4));
    assert!(demo_custom_write_narrows(host, Some(&open4), &room5));
    assert!(demo_custom_write_narrows(host, Some(&room4), &room5));
    assert!(demo_custom_write_narrows(host, Some(&room5), &room5));
    for (before, after) in [
        (None, room4.clone()),
        (Some(room4.clone()), open4.clone()),
        (Some(room5.clone()), room4.clone()),
        (Some(room4.clone()), entry(DemoGate::Room, gate, 4, b)),
        (Some(room4.clone()), entry(DemoGate::Room, other_gate, 4, a)),
        (
            Some("k3v9q2.rel_0123456789abcdef0123456789abcdef".to_owned()),
            room4.clone(),
        ),
    ] {
        assert!(
            !demo_custom_write_narrows(host, before.as_deref(), &after),
            "{before:?} {after}"
        );
    }
    // Read for another host, nothing narrows.
    assert!(!demo_custom_write_narrows(
        "other.example.com",
        Some(&open4),
        &room4
    ));
}
