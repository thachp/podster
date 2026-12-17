// The content and outbound Workers' version check (docs/spec/WORKER-VERSION-RECONCILE.md, ruling 121): the switch, the
// owner's record, one read of a Worker's deployments, and the judgement against the record.
use podster_core::worker_version::*;

const A: &str = "0a0a0a0a-0000-4000-8000-00000000000a";
const B: &str = "0b0b0b0b-0000-4000-8000-00000000000b";

fn share(version_id: &str, percentage: f64) -> Share {
    Share {
        version_id: version_id.to_owned(),
        percentage,
    }
}

fn ok(deployments: Vec<Vec<Share>>) -> Answer {
    Answer::Status {
        status: 200,
        deployments: Some(deployments),
    }
}

#[test]
fn the_switch_is_on_only_for_exactly_true() {
    assert!(switched_on(Some("true")));
    for off in [
        None,
        Some(""),
        Some("false"),
        Some("True"),
        Some("TRUE"),
        Some(" true"),
        Some("true\n"),
        Some("1"),
        Some("yes"),
    ] {
        assert!(!switched_on(off), "{off:?}");
    }
}

#[test]
fn a_version_id_is_a_lower_case_uuid() {
    assert!(version_id_form(A));
    assert!(version_id_form("12345678-9abc-def0-1234-56789abcdef0"));
    for bad in [
        "",
        "0A0A0A0A-0000-4000-8000-00000000000A",
        "0a0a0a0a000040008000000000000000000a",
        "0a0a0a0a-0000-4000-8000-00000000000",
        "0a0a0a0a-0000-4000-8000-00000000000ab",
        "0a0a0a0a-0000-4000-8000-00000000000g",
        "0a0a0a0a-0000-4000-8000-0000-0000000a",
        "0a0a0a0a--000-4000-8000-00000000000a",
        "------------------------------------",
        " 0a0a0a0a-0000-4000-8000-00000000000",
    ] {
        assert!(!version_id_form(bad), "{bad:?}");
    }
}

#[test]
fn the_record_is_two_version_ids_content_first() {
    let want = Expected {
        content: A.to_owned(),
        outbound: B.to_owned(),
    };
    for written in [
        format!("{A} {B}"),
        format!("{A} {B}\n"),
        format!("  {A}\t{B}  "),
        format!("{A}   {B}\r\n"),
    ] {
        assert_eq!(expected(&written).as_ref(), Some(&want), "{written:?}");
    }
    assert_eq!(want.of(CONTENT_WORKER), Some(A));
    assert_eq!(want.of(OUTBOUND_WORKER), Some(B));
    assert_eq!(want.of("podster-api"), None);
    for bad in [
        String::new(),
        "   ".to_owned(),
        A.to_owned(),
        format!("{A} {B} {A}"),
        format!("{A},{B}"),
        format!("{A} not-a-version"),
        format!("{} {B}", A.to_uppercase()),
    ] {
        assert_eq!(expected(&bad), None, "{bad:?}");
    }
}

#[test]
fn the_workers_and_codes_are_fixed() {
    assert_eq!(WORKERS, ["podster-content", "podster-outbound"]);
    assert_eq!(SWITCH, "CONTENT_VERSION_CHECK");
    assert_eq!(
        [WORKER_VERSION_DIFFERS, WORKER_VERSION_UNREAD],
        ["worker_version_differs", "worker_version_unread"]
    );
    // Every detail fits the findings' 64-character column, a version ID included.
    for detail in [SPLIT, NONE, REFUSED, UNSHAPED, UNAVAILABLE, MISSING, A] {
        assert!((1..=64).contains(&detail.len()), "{detail}");
    }
}

#[test]
fn a_matching_version_is_a_match() {
    assert_eq!(judge(A, &ok(vec![vec![share(A, 100.0)]])), Judgement::Match);
    // Only the latest deployment counts: an older one at another version is history.
    assert_eq!(
        judge(A, &ok(vec![vec![share(A, 100.0)], vec![share(B, 100.0)]])),
        Judgement::Match
    );
    // A version at 0 % beside the one at 100 % is no split, as deploy-content reads it.
    assert_eq!(
        judge(A, &ok(vec![vec![share(B, 0.0), share(A, 100.0)]])),
        Judgement::Match
    );
}

#[test]
fn another_version_split_or_nothing_differs() {
    assert_eq!(
        judge(A, &ok(vec![vec![share(B, 100.0)], vec![share(A, 100.0)]])),
        Judgement::Differs(B.to_owned())
    );
    assert_eq!(
        judge(A, &ok(vec![vec![share(A, 50.0), share(B, 50.0)]])),
        Judgement::Differs(SPLIT.to_owned())
    );
    assert_eq!(
        judge(A, &ok(vec![vec![share(A, 100.0), share(B, 100.0)]])),
        Judgement::Differs(SPLIT.to_owned())
    );
    assert_eq!(
        judge(A, &ok(vec![vec![]])),
        Judgement::Differs(SPLIT.to_owned())
    );
    assert_eq!(judge(A, &ok(vec![])), Judgement::Differs(NONE.to_owned()));
}

#[test]
fn a_failed_read_decides_nothing() {
    let status = |status: u16| Answer::Status {
        status,
        deployments: None,
    };
    assert_eq!(judge(A, &Answer::Nothing), Judgement::Unread(UNAVAILABLE));
    for refused in [401, 403] {
        assert_eq!(judge(A, &status(refused)), Judgement::Unread(REFUSED));
    }
    for unavailable in [429, 500, 502, 503, 599] {
        assert_eq!(
            judge(A, &status(unavailable)),
            Judgement::Unread(UNAVAILABLE)
        );
    }
    for unshaped in [200, 201, 204, 301, 400, 404] {
        assert_eq!(judge(A, &status(unshaped)), Judgement::Unread(UNSHAPED));
    }
    // A refusal or an outage is never read past, even with a body of deployments.
    let shaped = vec![vec![share(A, 100.0)]];
    for (code, want) in [(403, REFUSED), (503, UNAVAILABLE), (404, UNSHAPED)] {
        let answer = Answer::Status {
            status: code,
            deployments: Some(shaped.clone()),
        };
        assert_eq!(judge(A, &answer), Judgement::Unread(want));
    }
    // A single version at 100 % whose ID isn't of a version's form isn't one.
    assert_eq!(
        judge(A, &ok(vec![vec![share("not-a-version", 100.0)]])),
        Judgement::Unread(UNSHAPED)
    );
}
