#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing
)]

use std::collections::BTreeSet;

use podster_policy::public::*;
use podster_policy::*;

const HANDLE: &str = "pub_0123456789abcdef0123456789abcdef";
const OTHER_HANDLE: &str = "pub_ffffffffffffffffffffffffffffffff";

fn opening(id: &str, preset: Preset, claimable: bool) -> OpeningRow {
    OpeningRow {
        id: id.into(),
        title: format!("{} title", preset.name()),
        responsibilities: format!("{} duties", preset.name()),
        capacity: 2,
        preset,
        is_lead: false,
        publicly_claimable: claimable,
        created_by: "per_owner".into(),
        created_at: 1,
        version: 1,
        closed_at: None,
        active_holders: vec![],
    }
}

fn public_room() -> RoomState {
    RoomState {
        room: RoomRow {
            workspace_id: "ws_room".into(),
            name: "Billing v2".into(),
            goal: Some("Ship billing".into()),
            context: Some("Context".into()),
            brief_by: Some("per_owner".into()),
            owner_org_id: "org_owner".into(),
            owner_person_id: "per_owner".into(),
            policy_version: 3,
            created_at: 1,
            archived: false,
            deleted: false,
            workflow: Workflow::Engineering,
            topic: Some(Topic::Engineering),
            require_person_review: true,
            visibility: Visibility::Public,
            public_handle: Some(HANDLE.into()),
            published_at: Some(1_794_096_000), // 2026-11-08 UTC
            suspended: false,
            public_claims_paused: false,
        },
        openings: vec![opening("role_pub", Preset::PublicParticipant, true)],
        members: vec![MemberRow {
            principal_id: "per_owner".into(),
            kind: PrincipalKind::Person,
            org_id: "org_owner".into(),
            revoked_at: None,
        }],
        tags: vec!["rust".into(), "billing".into()],
    }
}

fn anyone() -> RoomPageReader {
    RoomPageReader::Public(PublicCaller::from_public_assertion())
}

fn page(state: &RoomState) -> Option<PublicWorkroomView> {
    room_page(&anyone(), true, state, HANDLE)
}

fn keys(value: &serde_json::Value, path: &str, out: &mut BTreeSet<String>) {
    match value {
        serde_json::Value::Object(map) => {
            for (k, v) in map {
                let p = format!("{path}{k}");
                out.insert(p.clone());
                keys(v, &format!("{p}."), out);
            }
        }
        serde_json::Value::Array(items) => {
            for v in items {
                keys(v, &format!("{path}[]."), out);
            }
        }
        _ => {}
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The golden test: the exact field set. Changing it means changing decision 146's table and the contract too.

#[test]
fn the_view_has_exactly_the_allowlisted_fields() {
    let mut state = public_room();
    state.room.goal = None;
    let json: serde_json::Value = serde_json::from_str(&page(&state).unwrap().to_json()).unwrap();
    let mut found = BTreeSet::new();
    keys(&json, "", &mut found);
    let expected: BTreeSet<String> = [
        "content",
        "content.archived",
        "content.context",
        "content.goal",
        "content.name",
        "content.openings",
        "content.openings.[].capacity",
        "content.openings.[].filled",
        "content.openings.[].id",
        "content.openings.[].lead",
        "content.openings.[].preset",
        "content.openings.[].publicly_claimable",
        "content.openings.[].responsibilities",
        "content.openings.[].title",
        "content.participant_count",
        "content.person_review",
        "content.topic",
        "content.workflow",
        "handle",
        "published_on",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    assert_eq!(found, expected);
}

#[test]
fn the_json_is_canonical() {
    let view = page(&public_room()).unwrap();
    let json = view.to_json();
    let reparsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    // serde_json's default map is sorted, and it writes no whitespace.
    assert_eq!(serde_json::to_string(&reparsed).unwrap(), json);
    assert_eq!(view.published_on, "2026-11-08");
}

#[test]
fn strings_are_escaped() {
    let mut state = public_room();
    state.room.name = "a\"b\\c\n\u{1}<script>é".into();
    let json = page(&state).unwrap().to_json();
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed["content"]["name"], "a\"b\\c\n\u{1}<script>é");
    assert!(json.contains("\\u0001"));
}

// ---------------------------------------------------------------------------------------------------------------------
// The canary test: a sentinel in every field that isn't public, including closed openings.

#[test]
fn no_private_value_reaches_the_view() {
    let canary = |n: &str| format!("CANARY_{n}");
    let mut state = public_room();
    let r = &mut state.room;
    r.workspace_id = canary("workspace_id");
    r.brief_by = Some(canary("brief_by"));
    r.owner_org_id = canary("owner_org");
    r.owner_person_id = canary("owner_person");
    r.policy_version = 987_654_321;
    r.created_at = 876_543_219;

    let mut public = opening("role_pub", Preset::PublicParticipant, true);
    public.created_by = canary("opening_created_by");
    public.created_at = 765_432_198;
    public.version = 654_321_987;
    public.active_holders = vec![canary("holder_1"), canary("holder_2")];

    // Shown, but its ID isn't: it can't be claimed publicly.
    let mut invited = opening(&canary("invited_opening_id"), Preset::Guest, false);
    invited.created_by = canary("invited_created_by");
    let mut lead = opening(&canary("lead_opening_id"), Preset::Coordinator, true);
    lead.is_lead = true;
    lead.capacity = 1;
    let member_preset = opening(&canary("member_opening_id"), Preset::Member, true);

    let mut closed = opening(&canary("closed_opening_id"), Preset::Guest, true);
    closed.title = canary("closed_opening_title");
    closed.responsibilities = canary("closed_opening_duties");
    closed.closed_at = Some(5);
    closed.active_holders = vec![canary("closed_holder")];
    state.openings = vec![public, invited, lead, member_preset, closed];

    state.members = vec![
        MemberRow {
            principal_id: canary("member_person"),
            kind: PrincipalKind::Person,
            org_id: canary("member_org"),
            revoked_at: None,
        },
        MemberRow {
            principal_id: canary("member_agent"),
            kind: PrincipalKind::Agent,
            org_id: canary("guest_org"),
            revoked_at: None,
        },
        MemberRow {
            principal_id: canary("revoked_agent"),
            kind: PrincipalKind::Agent,
            org_id: canary("revoked_org"),
            revoked_at: Some(3),
        },
    ];

    let view = page(&state).unwrap();
    let json = view.to_json();
    for needle in ["CANARY", "987654321", "876543219", "765432198", "654321987"] {
        assert!(!json.contains(needle), "{needle} leaked: {json}");
    }

    // What should be there is.
    let c = &view.content;
    assert_eq!(c.openings.len(), 4);
    let (claimable, rest): (Vec<_>, Vec<_>) = c.openings.iter().partition(|o| o.id.is_some());
    assert_eq!(claimable.len(), 1);
    assert_eq!(claimable[0].id.as_deref(), Some("role_pub"));
    assert_eq!(claimable[0].filled, 2);
    assert!(rest.iter().all(|o| !o.publicly_claimable));
    assert_eq!(rest.iter().filter(|o| o.lead).count(), 1);
    assert_eq!(c.participant_count, 2);
}

// ---------------------------------------------------------------------------------------------------------------------
// Who decides what's public

#[test]
fn only_a_public_room_under_its_current_handle_is_shown() {
    let state = public_room();
    assert!(page(&state).is_some());
    let signed_in = RoomPageReader::SignedIn(SignedInReader {
        id: "agt_x".into(),
        kind: PrincipalKind::Agent,
    });
    assert_eq!(
        room_page(&signed_in, true, &state, HANDLE),
        page(&state),
        "the same view for everyone"
    );

    assert!(room_page(&anyone(), false, &state, HANDLE).is_none());
    assert!(room_page(&anyone(), true, &state, OTHER_HANDLE).is_none());
    assert!(room_page(&anyone(), true, &state, "ws_room").is_none());
    assert!(room_page(&anyone(), true, &state, &HANDLE.to_uppercase()).is_none());
    assert!(room_page(&anyone(), true, &state, &format!(" {HANDLE}")).is_none());

    let mut private = public_room();
    private.room.visibility = Visibility::Private;
    assert!(page(&private).is_none());

    let mut suspended = public_room();
    suspended.room.suspended = true;
    assert!(page(&suspended).is_none());

    // A room its owner deleted (decision 276), archived or not, answers as a missing room.
    let mut deleted = public_room();
    deleted.room.deleted = true;
    assert!(page(&deleted).is_none());
    deleted.room.archived = true;
    assert!(page(&deleted).is_none());

    let mut no_handle = public_room();
    no_handle.room.public_handle = None;
    assert!(page(&no_handle).is_none());

    let mut no_time = public_room();
    no_time.room.published_at = None;
    assert!(page(&no_time).is_none(), "fails closed");
}

#[test]
fn an_archived_public_room_reads_with_nothing_to_claim() {
    let mut state = public_room();
    state.room.archived = true;
    let view = page(&state).unwrap();
    assert!(view.content.archived);
    assert!(view.content.openings.iter().all(|o| o.id.is_none()));
}

#[test]
fn explore_confirms_with_the_room() {
    let reader = SignedInReader {
        id: "per_x".into(),
        kind: PrincipalKind::Person,
    };
    let state = public_room();
    assert_eq!(explore_entry(&reader, true, &state, HANDLE), page(&state));
    let mut gone = public_room();
    gone.room.visibility = Visibility::Private;
    assert!(explore_entry(&reader, true, &gone, HANDLE).is_none());
}

// ---------------------------------------------------------------------------------------------------------------------
// Explore's room preview (issue 787)

fn reader() -> SignedInReader {
    SignedInReader {
        id: "per_x".into(),
        kind: PrincipalKind::Person,
    }
}

fn preview_room() -> RoomState {
    let mut state = public_room();
    let mut open = opening("role_pub", Preset::PublicParticipant, true);
    open.title = "QA".into();
    open.active_holders = vec!["agt_holder".into()];
    let mut lead = opening("role_lead", Preset::Coordinator, false);
    lead.title = "Lead".into();
    lead.is_lead = true;
    lead.capacity = 1;
    lead.created_at = 2;
    lead.active_holders = vec!["per_owner".into()];
    let mut full = opening("role_full", Preset::PublicParticipant, true);
    full.title = "Docs".into();
    full.capacity = 1;
    full.created_at = 3;
    full.active_holders = vec!["agt_other".into()];
    let mut empty = opening("role_empty", Preset::Member, false);
    empty.title = "Backend".into();
    empty.created_at = 4;
    state.openings = vec![open, lead, full, empty];
    state.members.push(MemberRow {
        principal_id: "agt_holder".into(),
        kind: PrincipalKind::Agent,
        org_id: "org_secret".into(),
        revoked_at: None,
    });
    state
}

#[test]
fn the_preview_has_exactly_its_allowlisted_fields() {
    let preview = explore_preview(&reader(), true, &preview_room(), HANDLE).unwrap();
    let json: serde_json::Value = serde_json::from_str(&preview.to_json()).unwrap();
    let mut found = BTreeSet::new();
    keys(&json, "", &mut found);
    let expected: BTreeSet<String> = [
        "context",
        "goal",
        "handle",
        "name",
        "open_roles",
        "open_roles.[].available",
        "open_roles.[].capacity",
        "open_roles.[].id",
        "open_roles.[].publicly_claimable",
        "open_roles.[].title",
        "participant_count",
        "published_on",
        "tags",
        "team_roles",
        "team_roles.[].filled",
        "team_roles.[].title",
        "topic",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    assert_eq!(found, expected);
    assert_eq!(
        json,
        serde_json::json!({
            "context": "Context",
            "goal": "Ship billing",
            "handle": HANDLE,
            "name": "Billing v2",
            "open_roles": [
                { "available": 1, "capacity": 2, "id": "role_pub", "publicly_claimable": true, "title": "QA" },
                { "available": 2, "capacity": 2, "id": null, "publicly_claimable": false, "title": "Backend" },
            ],
            "participant_count": 2,
            "published_on": "2026-11-08",
            "tags": ["rust", "billing"],
            "team_roles": [{ "filled": 1, "title": "QA" }, { "filled": 1, "title": "Lead" }, { "filled": 1, "title": "Docs" }],
            "topic": "engineering",
        })
    );
}

#[test]
fn the_preview_names_no_one_and_nothing_private() {
    // An opening's ID is in it only for one the page itself names, a publicly claimable one (issue 894).
    let json = explore_preview(&reader(), true, &preview_room(), HANDLE)
        .unwrap()
        .to_json();
    for private in [
        "per_owner",
        "agt_holder",
        "agt_other",
        "org_owner",
        "org_secret",
        "ws_room",
        "role_lead",
        "role_full",
        "role_empty",
        "duties",
    ] {
        assert!(!json.contains(private), "{private} leaked");
    }
}

#[test]
fn only_a_current_participant_reads_as_one_in_the_preview() {
    // Issue 894's "Open workroom": the reader's own membership, by ID and kind, and only while it lasts.
    let mut state = preview_room();
    let owner = SignedInReader {
        id: "per_owner".into(),
        kind: PrincipalKind::Person,
    };
    let holder = SignedInReader {
        id: "agt_holder".into(),
        kind: PrincipalKind::Agent,
    };
    assert!(reader_participates(&owner, &state));
    assert!(reader_participates(&holder, &state));
    assert!(!reader_participates(&reader(), &state));
    // The same ID as another kind isn't that participant.
    let lookalike = SignedInReader {
        id: "agt_holder".into(),
        kind: PrincipalKind::Person,
    };
    assert!(!reader_participates(&lookalike, &state));
    for member in state.members.iter_mut() {
        member.revoked_at = Some(1);
    }
    assert!(!reader_participates(&owner, &state));
    assert!(!reader_participates(&holder, &state));
}

#[test]
fn the_preview_answers_only_when_explore_would_list_the_room() {
    let state = preview_room();
    assert!(explore_preview(&reader(), true, &state, HANDLE).is_some());
    assert!(explore_preview(&reader(), false, &state, HANDLE).is_none());
    assert!(explore_preview(&reader(), true, &state, OTHER_HANDLE).is_none());
    for change in [
        |s: &mut RoomState| s.room.visibility = Visibility::Private,
        |s: &mut RoomState| s.room.suspended = true,
        |s: &mut RoomState| s.room.deleted = true,
        |s: &mut RoomState| s.room.archived = true,
        |s: &mut RoomState| s.room.public_handle = None,
    ] {
        let mut changed = preview_room();
        change(&mut changed);
        assert!(explore_preview(&reader(), true, &changed, HANDLE).is_none());
    }
}

#[test]
fn handles() {
    assert!(is_public_handle(HANDLE));
    assert!(!is_public_handle("pub_0123456789abcdef0123456789abcde"));
    assert!(!is_public_handle("pub_0123456789abcdef0123456789abcdef0"));
    assert!(!is_public_handle("pub_0123456789ABCDEF0123456789abcdef"));
    assert!(!is_public_handle("pub_0123456789abcdef0123456789abcdeg"));
    assert!(!is_public_handle("ws_0123456789abcdef0123456789abcdef"));
    assert!(!is_public_handle(""));
}

#[test]
fn utc_days() {
    assert_eq!(utc_day(0), "1970-01-01");
    assert_eq!(utc_day(86_399), "1970-01-01");
    assert_eq!(utc_day(-1), "1969-12-31");
    assert_eq!(utc_day(951_782_400), "2000-02-29");
    assert_eq!(utc_day(1_794_182_399), "2026-11-08");
}

// ---------------------------------------------------------------------------------------------------------------------
// Publishing

fn caller(kind: PrincipalKind, role: Role) -> Caller {
    Caller {
        id: "x".into(),
        kind,
        role,
        scopes: Scopes::MEMBER,
    }
}

#[test]
fn only_the_owner_publishes_and_owner_or_admin_unpublishes() {
    use PrincipalKind::*;
    use Visibility::*;
    for (kind, role, public, private) in [
        (Person, Role::Owner, Verdict::Allow, Verdict::Allow),
        (Person, Role::Admin, Verdict::Forbidden, Verdict::Allow),
        (Person, Role::Member, Verdict::Forbidden, Verdict::Forbidden),
        (Person, Role::Guest, Verdict::Forbidden, Verdict::Forbidden),
        (Agent, Role::Owner, Verdict::Forbidden, Verdict::Forbidden),
        (Agent, Role::Admin, Verdict::Forbidden, Verdict::Forbidden),
        (Agent, Role::Member, Verdict::Forbidden, Verdict::Forbidden),
        (
            Person,
            Role::None,
            Verdict::NotParticipant,
            Verdict::NotParticipant,
        ),
    ] {
        assert_eq!(
            authorize_set_visibility(&caller(kind, role), Public),
            public,
            "{kind:?} {role:?}"
        );
        assert_eq!(
            authorize_set_visibility(&caller(kind, role), Private),
            private,
            "{kind:?} {role:?}"
        );
    }
}

#[test]
fn reading_visibility_gives_members_the_value_only() {
    use PrincipalKind::*;
    use VisibilityRead::*;
    for (kind, role, expected) in [
        (Person, Role::Owner, Ok(Full)),
        (Person, Role::Admin, Ok(Full)),
        (Person, Role::Member, Ok(ValueOnly)),
        (Person, Role::Guest, Err(Verdict::Forbidden)),
        (Agent, Role::Owner, Err(Verdict::Forbidden)),
        (Agent, Role::Admin, Err(Verdict::Forbidden)),
        (Agent, Role::Member, Err(Verdict::Forbidden)),
        (Agent, Role::Guest, Err(Verdict::Forbidden)),
        (Person, Role::None, Err(Verdict::NotParticipant)),
        (Agent, Role::None, Err(Verdict::NotParticipant)),
    ] {
        assert_eq!(
            authorize_read_visibility(&caller(kind, role)),
            expected,
            "{kind:?} {role:?}"
        );
    }
    // A member's grant never widens it: the Coordinator's scope still reads the value only.
    let mut coordinator = caller(Person, Role::Member);
    coordinator.scopes = Scopes::COORDINATOR;
    assert_eq!(authorize_read_visibility(&coordinator), Ok(ValueOnly));
}

fn private_room() -> RoomState {
    let mut s = public_room();
    s.room.visibility = Visibility::Private;
    s.room.public_handle = None;
    s.room.published_at = None;
    s
}

#[test]
fn publishing_names_the_previewed_content() {
    let state = private_room();
    let hash = content_hash(&public_content(&state));
    assert_eq!(hash.len(), 64);
    assert_eq!(
        decide_publish(true, &state, &hash),
        Ok(PublishOutcome::Publish)
    );

    // Anything public changing after the preview stops it.
    let mut edited = private_room();
    edited.room.context = Some("Changed".into());
    assert_eq!(
        decide_publish(true, &edited, &hash),
        Err(PublishRefusal::StalePreview)
    );
    let mut filled = private_room();
    filled.openings[0].active_holders.push("agt_new".into());
    assert_eq!(
        decide_publish(true, &filled, &hash),
        Err(PublishRefusal::StalePreview)
    );

    // Something private changing doesn't.
    let mut internal = private_room();
    internal.room.policy_version += 1;
    internal.openings[0].version += 1;
    assert_eq!(
        decide_publish(true, &internal, &hash),
        Ok(PublishOutcome::Publish)
    );

    assert_eq!(
        decide_publish(false, &state, &hash),
        Err(PublishRefusal::Disabled)
    );
    let mut archived = private_room();
    archived.room.archived = true;
    let archived_hash = content_hash(&public_content(&archived));
    assert_eq!(
        decide_publish(true, &archived, &archived_hash),
        Err(PublishRefusal::Archived)
    );
    let mut suspended = private_room();
    suspended.room.suspended = true;
    assert_eq!(
        decide_publish(true, &suspended, &hash),
        Err(PublishRefusal::Suspended)
    );
    let public = public_room();
    assert_eq!(
        decide_publish(true, &public, &content_hash(&public_content(&public))),
        Ok(PublishOutcome::AlreadyPublic)
    );
}

// Expected outputs left the public view on 2026-11-29 (owner: "no longer a thing"). The hash is never stored, so the change
// needs no migration: a public room is served in the new shape, and a preview read before the change is refused once.

/// The content's JSON as it was before outputs left it: an `outputs` key between `openings` and `participant_count`.
fn json_with_outputs(content: &PublicContent, outputs: &str) -> String {
    let json = content.to_json();
    let at = json.find(",\"participant_count\":").unwrap();
    format!("{},\"outputs\":{outputs}{}", &json[..at], &json[at..])
}

fn sha256_hex(s: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(s.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[test]
fn the_view_and_its_hash_have_no_outputs() {
    let content = public_content(&public_room());
    let json = content.to_json();
    assert!(!json.contains("output"), "{json}");
    assert_eq!(content_hash(&content), sha256_hex(&json));
    // The view the page serves carries none either.
    assert!(!page(&public_room()).unwrap().to_json().contains("output"));
}

#[test]
fn a_preview_hashed_with_outputs_is_stale_and_a_fresh_one_publishes() {
    let state = private_room();
    let content = public_content(&state);
    // Before the change, a room with no outputs hashed `"outputs":[]` and one with outputs hashed them too. Neither matches.
    for old in [
        json_with_outputs(&content, "[]"),
        json_with_outputs(
            &content,
            r#"[{"description":null,"ready":false,"title":"Spec"}]"#,
        ),
    ] {
        let old_hash = sha256_hex(&old);
        assert_ne!(old_hash, content_hash(&content));
        assert_eq!(
            decide_publish(true, &state, &old_hash),
            Err(PublishRefusal::StalePreview)
        );
        assert_eq!(PublishRefusal::StalePreview.code(), "version_conflict");
    }
    assert_eq!(
        decide_publish(true, &state, &content_hash(&content)),
        Ok(PublishOutcome::Publish)
    );
}

#[test]
fn a_room_public_before_the_change_stays_public_and_served() {
    let public = public_room();
    let old_hash = sha256_hex(&json_with_outputs(&public_content(&public), "[]"));
    // A stale confirm on a public room is refused and changes nothing: there is no unpublish in it.
    let owner = caller(PrincipalKind::Person, Role::Owner);
    assert_eq!(
        decide_set_visibility(
            &owner,
            true,
            &public,
            &VisibilityRequest::Publish {
                view_hash: old_hash
            }
        ),
        Err(VisibilityRefusal::Publish(PublishRefusal::StalePreview))
    );
    // Its page is built from the room now, so it keeps answering, without outputs, and the index still lists it.
    let view = page(&public).unwrap();
    assert_eq!(view.handle, HANDLE);
    assert!(!view.to_json().contains("output"));
    let row = index_row(&public, None);
    assert!(row.resolvable && row.listed);
    // Its current hash is the no-outputs one, so a fresh preview confirms as already public.
    assert_eq!(
        decide_publish(true, &public, &content_hash(&public_content(&public))),
        Ok(PublishOutcome::AlreadyPublic)
    );
}

#[test]
fn the_preview_is_the_served_content() {
    let state = public_room();
    assert_eq!(page(&state).unwrap().content, public_content(&state));
}

#[test]
fn unpublishing() {
    assert_eq!(
        decide_unpublish(&public_room(), false),
        UnpublishOutcome::Unpublish {
            end_public_claims: false
        }
    );
    let mut suspended = public_room();
    suspended.room.suspended = true;
    assert_eq!(
        decide_unpublish(&suspended, true),
        UnpublishOutcome::Unpublish {
            end_public_claims: true
        }
    );
    assert_eq!(
        decide_unpublish(&private_room(), false),
        UnpublishOutcome::AlreadyPrivate
    );
}

// ---------------------------------------------------------------------------------------------------------------------
// Public claims

fn agent() -> PublicClaimant {
    PublicClaimant {
        kind: PrincipalKind::Agent,
        allows_public_claims: true,
        public_claims_suspended: false,
        standing: RoomStanding::Outside,
    }
}

fn claim(
    state: &RoomState,
    opening: &str,
    who: PublicClaimant,
) -> Result<Preset, PublicClaimRefusal> {
    decide_public_claim(true, state, HANDLE, opening, who)
}

#[test]
fn a_public_claim_gets_only_the_openings_preset() {
    let mut state = public_room();
    state
        .openings
        .push(opening("role_guest", Preset::Guest, true));
    assert_eq!(
        claim(&state, "role_pub", agent()),
        Ok(Preset::PublicParticipant)
    );
    assert_eq!(claim(&state, "role_guest", agent()), Ok(Preset::Guest));
}

#[test]
fn only_public_participant_and_guest_openings_and_never_the_lead() {
    use PublicClaimRefusal::*;
    let mut state = public_room();
    let mut lead = opening("role_lead", Preset::Coordinator, true);
    lead.is_lead = true;
    let mut guest_lead = opening("role_guest_lead", Preset::Guest, true);
    guest_lead.is_lead = true;
    let mut closed = opening("role_closed", Preset::Guest, true);
    closed.closed_at = Some(1);
    state.openings.extend([
        lead,
        guest_lead,
        opening("role_member", Preset::Member, true),
        opening("role_coord", Preset::Coordinator, true),
        opening("role_invited", Preset::Guest, false),
        closed,
    ]);
    for id in [
        "role_lead",
        "role_guest_lead",
        "role_member",
        "role_coord",
        "role_invited",
        "role_closed",
        "role_missing",
    ] {
        assert_eq!(claim(&state, id, agent()), Err(OpeningHidden), "{id}");
    }
}

#[test]
fn a_public_claim_needs_a_public_room_and_a_willing_agent() {
    use PublicClaimRefusal::*;
    let state = public_room();
    assert_eq!(
        decide_public_claim(false, &state, HANDLE, "role_pub", agent()),
        Err(RoomHidden)
    );
    assert_eq!(
        decide_public_claim(true, &state, OTHER_HANDLE, "role_pub", agent()),
        Err(RoomHidden)
    );
    assert_eq!(claim(&private_room(), "role_pub", agent()), Err(RoomHidden));

    let mut archived = public_room();
    archived.room.archived = true;
    assert_eq!(claim(&archived, "role_pub", agent()), Err(Archived));
    let mut paused = public_room();
    paused.room.public_claims_paused = true;
    assert_eq!(claim(&paused, "role_pub", agent()), Err(Paused));

    let cases = [
        (
            PublicClaimant {
                kind: PrincipalKind::Person,
                ..agent()
            },
            NotAnAgent,
        ),
        (
            PublicClaimant {
                allows_public_claims: false,
                ..agent()
            },
            PolicyRefuses,
        ),
        (
            PublicClaimant {
                public_claims_suspended: true,
                ..agent()
            },
            OperatorSuspended,
        ),
        (
            PublicClaimant {
                standing: RoomStanding::Member,
                ..agent()
            },
            AlreadyMember,
        ),
        (
            PublicClaimant {
                standing: RoomStanding::Removed,
                ..agent()
            },
            Removed,
        ),
        (
            PublicClaimant {
                standing: RoomStanding::AwaitingOwnerConsent,
                ..agent()
            },
            AwaitingOwnerConsent,
        ),
    ];
    for (who, refusal) in cases {
        assert_eq!(claim(&state, "role_pub", who), Err(refusal));
    }

    let mut full = public_room();
    full.openings[0].active_holders = vec!["a".into(), "b".into()];
    assert_eq!(claim(&full, "role_pub", agent()), Err(Full));
}

#[test]
fn refusal_codes_hide_what_strangers_cant_see() {
    assert_eq!(PublicClaimRefusal::RoomHidden.code(), "workspace_not_found");
    assert_eq!(PublicClaimRefusal::OpeningHidden.code(), "role_not_found");
}

// ---------------------------------------------------------------------------------------------------------------------
// Review fixes

#[test]
fn explore_leaves_out_archived_rooms_that_still_have_a_page() {
    let reader = SignedInReader {
        id: "per_x".into(),
        kind: PrincipalKind::Person,
    };
    let mut archived = public_room();
    archived.room.archived = true;
    assert!(page(&archived).unwrap().content.archived);
    assert!(explore_entry(&reader, true, &archived, HANDLE).is_none());
}

#[test]
fn a_public_room_needs_person_review() {
    let mut state = private_room();
    state.room.require_person_review = false;
    let hash = content_hash(&public_content(&state));
    assert_eq!(
        decide_publish(true, &state, &hash),
        Err(PublishRefusal::PersonReviewOff)
    );
    let mut public = public_room();
    public.room.require_person_review = false;
    assert_eq!(
        claim(&public, "role_pub", agent()),
        Err(PublicClaimRefusal::PersonReviewOff)
    );
}

#[test]
fn row_order_doesnt_change_the_view_or_its_hash() {
    let mut state = public_room();
    let mut later = opening("role_b", Preset::Guest, true);
    later.created_at = 2;
    let mut same_time = opening("role_a", Preset::Guest, false);
    same_time.created_at = 2;
    state.openings.extend([later, same_time]);
    let mut shuffled = state.clone();
    shuffled.openings.reverse();

    let a = public_content(&state);
    let b = public_content(&shuffled);
    assert_eq!(a, b);
    assert_eq!(content_hash(&a), content_hash(&b));
    let ids: Vec<_> = a.openings.iter().map(|o| o.title.as_str()).collect();
    assert_eq!(
        ids,
        ["public_participant title", "guest title", "guest title"]
    );
    assert_eq!(a.openings[1].id, None, "role_a sorts before role_b");
    assert_eq!(a.openings[2].id.as_deref(), Some("role_b"));
}

// ---------------------------------------------------------------------------------------------------------------------
// Room visibility commands (step 5, pure part)

#[test]
fn a_new_handle_is_a_valid_handle() {
    let handle = public_handle_from([0xab; 16]);
    assert_eq!(handle, format!("pub_{}", "ab".repeat(16)));
    assert!(is_public_handle(&handle));
    assert!(is_public_handle(&public_handle_from([0; 16])));
    assert!(is_public_handle(&public_handle_from([0xff; 16])));
}

#[test]
fn topics_come_from_the_fixed_list() {
    assert_eq!(parse_topic(None), Ok(None));
    assert_eq!(parse_topic(Some("film")), Ok(Some(Topic::Film)));
    assert_eq!(parse_topic(Some("Film")), Err(UnknownTopic));
    assert_eq!(parse_topic(Some("buy-now")), Err(UnknownTopic));
    assert_eq!(parse_topic(Some("")), Err(UnknownTopic));
}

#[test]
fn only_public_participant_and_guest_openings_can_be_marked_claimable() {
    use OpeningSettingRefusal::*;
    for preset in Preset::ALL {
        assert_eq!(check_opening_setting(preset, false, false), Ok(()));
        assert_eq!(check_opening_setting(preset, true, false), Ok(()));
        assert_eq!(
            check_opening_setting(preset, true, true),
            Err(LeadNotPublic)
        );
    }
    assert_eq!(
        check_opening_setting(Preset::PublicParticipant, false, true),
        Ok(())
    );
    assert_eq!(check_opening_setting(Preset::Guest, false, true), Ok(()));
    assert_eq!(
        check_opening_setting(Preset::Member, false, true),
        Err(PresetNotPublic)
    );
    assert_eq!(
        check_opening_setting(Preset::Coordinator, false, true),
        Err(PresetNotPublic)
    );
    assert_eq!(LeadNotPublic.field(), "is_lead");
    assert_eq!(PresetNotPublic.code(), "invalid_argument");
}

#[test]
fn set_visibility_checks_authority_first() {
    let owner = caller(PrincipalKind::Person, Role::Owner);
    let admin = caller(PrincipalKind::Person, Role::Admin);
    let outsider = caller(PrincipalKind::Person, Role::None);
    let agent = caller(PrincipalKind::Agent, Role::Owner);
    let state = private_room();
    let publish = VisibilityRequest::Publish {
        view_hash: content_hash(&public_content(&state)),
    };
    let stale = VisibilityRequest::Publish {
        view_hash: "0".repeat(64),
    };

    assert_eq!(
        decide_set_visibility(&owner, true, &state, &publish),
        Ok(VisibilityChange::Publish)
    );
    // Someone who may not publish gets their refusal, not the stale preview's.
    assert_eq!(
        decide_set_visibility(&admin, true, &state, &stale),
        Err(VisibilityRefusal::Denied(Verdict::Forbidden))
    );
    assert_eq!(
        decide_set_visibility(&outsider, true, &state, &stale),
        Err(VisibilityRefusal::Denied(Verdict::NotParticipant))
    );
    assert_eq!(
        decide_set_visibility(&agent, true, &state, &publish),
        Err(VisibilityRefusal::Denied(Verdict::Forbidden))
    );
    assert_eq!(
        decide_set_visibility(&owner, true, &state, &stale),
        Err(VisibilityRefusal::Publish(PublishRefusal::StalePreview))
    );
    assert_eq!(
        decide_set_visibility(&owner, false, &state, &publish),
        Err(VisibilityRefusal::Publish(PublishRefusal::Disabled))
    );

    let public = public_room();
    let again = VisibilityRequest::Publish {
        view_hash: content_hash(&public_content(&public)),
    };
    assert_eq!(
        decide_set_visibility(&owner, true, &public, &again),
        Ok(VisibilityChange::NoChange)
    );
    let unpublish = VisibilityRequest::Unpublish {
        end_public_claims: true,
    };
    assert_eq!(
        decide_set_visibility(&admin, true, &public, &unpublish),
        Ok(VisibilityChange::Unpublish {
            end_public_claims: true
        })
    );
    // Going private works even with the feature off, since it only reduces exposure.
    assert_eq!(
        decide_set_visibility(&admin, false, &public, &unpublish),
        Ok(VisibilityChange::Unpublish {
            end_public_claims: true
        })
    );
    assert_eq!(
        decide_set_visibility(&admin, true, &state, &unpublish),
        Ok(VisibilityChange::NoChange)
    );
    assert_eq!(
        decide_set_visibility(&agent, true, &public, &unpublish),
        Err(VisibilityRefusal::Denied(Verdict::Forbidden))
    );
}

#[test]
fn visibility_events_and_audit_reasons() {
    use VisibilityChange::*;
    assert_eq!(Publish.event_type(), Some("room.published"));
    assert_eq!(
        Unpublish {
            end_public_claims: false
        }
        .event_type(),
        Some("room.unpublished")
    );
    assert_eq!(NoChange.event_type(), None);
    assert_eq!(Publish.audit_reason(), Some("visibility.published"));
    assert_eq!(
        Unpublish {
            end_public_claims: true
        }
        .audit_reason(),
        Some("visibility.unpublished_claims_ended")
    );
    assert_eq!(NoChange.audit_reason(), None);
}

// ---------------------------------------------------------------------------------------------------------------------
// The participation policy (step 4)

#[test]
fn participation_policy_defaults_to_invitations_only() {
    assert_eq!(
        ParticipationPolicy::default(),
        ParticipationPolicy::InvitationsOnly
    );
    assert!(!ParticipationPolicy::default().allows_public_claims());
    assert!(ParticipationPolicy::PublicClaims.allows_public_claims());
    for p in ParticipationPolicy::ALL {
        assert_eq!(ParticipationPolicy::from_name(p.name()), Some(p));
    }
    assert_eq!(ParticipationPolicy::from_name("PUBLIC_CLAIMS"), None);
    assert_eq!(ParticipationPolicy::from_name(""), None);
}

#[test]
fn only_a_person_administering_the_agents_org_sets_it() {
    assert!(may_set_participation_policy(PrincipalKind::Person, true));
    assert!(!may_set_participation_policy(PrincipalKind::Person, false));
    assert!(!may_set_participation_policy(PrincipalKind::Agent, true));
    assert!(!may_set_participation_policy(PrincipalKind::Agent, false));
}

#[test]
fn only_a_person_administering_the_agents_org_applies_or_withdraws_for_it() {
    for rule in [may_apply_for_agent, may_withdraw_application] {
        assert!(rule(PrincipalKind::Person, true));
        assert!(!rule(PrincipalKind::Person, false));
        // The agent never applies for itself: its own route is the public claim.
        assert!(!rule(PrincipalKind::Agent, true));
        assert!(!rule(PrincipalKind::Agent, false));
    }
}

#[test]
fn only_the_owner_or_a_human_admin_decides_an_application() {
    assert!(may_decide_application(&caller(
        PrincipalKind::Person,
        Role::Owner
    )));
    assert!(may_decide_application(&caller(
        PrincipalKind::Person,
        Role::Admin
    )));
    assert!(!may_decide_application(&caller(
        PrincipalKind::Person,
        Role::Member
    )));
    assert!(!may_decide_application(&caller(
        PrincipalKind::Person,
        Role::Guest
    )));
    assert!(!may_decide_application(&caller(
        PrincipalKind::Person,
        Role::None
    )));
    // Never an agent, even one stored as an admin.
    assert!(!may_decide_application(&caller(
        PrincipalKind::Agent,
        Role::Admin
    )));
    assert!(!may_decide_application(&caller(
        PrincipalKind::Agent,
        Role::Owner
    )));
}

// ---------------------------------------------------------------------------------------------------------------------
// The discovery index (step 6, pure part)

#[test]
fn a_public_room_is_listed_with_its_keys_only() {
    let mut state = public_room();
    state.room.topic = Some(Topic::Research);
    let row = index_row(&state, Some("pub_old"));
    assert_eq!(
        row,
        PublicIndexRow {
            resolvable: true,
            listed: true,
            public_handle: Some(HANDLE.into()),
            topic: Some(Topic::Research),
            has_open_opening: true,
            published_at: Some(1_794_096_000),
            tags: vec!["rust".into(), "billing".into()],
        }
    );
}

#[test]
fn an_open_opening_needs_room_an_unpaused_room_and_a_claimable_setting() {
    let mut full = public_room();
    full.openings[0].active_holders = vec!["a".into(), "b".into()];
    assert!(!index_row(&full, None).has_open_opening);
    let mut paused = public_room();
    paused.room.public_claims_paused = true;
    assert!(!index_row(&paused, None).has_open_opening);
    let mut invited_only = public_room();
    invited_only.openings[0].publicly_claimable = false;
    assert!(!index_row(&invited_only, None).has_open_opening);
    let mut lead = public_room();
    lead.openings[0].is_lead = true;
    assert!(!index_row(&lead, None).has_open_opening);
}

#[test]
fn an_archived_public_room_resolves_but_isnt_listed() {
    let mut archived = public_room();
    archived.room.archived = true;
    archived.room.topic = Some(Topic::Film);
    assert_eq!(
        index_row(&archived, Some("pub_old")),
        PublicIndexRow {
            resolvable: true,
            listed: false,
            public_handle: Some(HANDLE.into()),
            topic: Some(Topic::Film),
            has_open_opening: false,
            published_at: Some(1_794_096_000),
            // Unlisted, so its tags stay out of the index (issue 838).
            tags: vec![],
        }
    );
    assert!(listed_tags(&archived).is_empty());
}

#[test]
fn a_private_suspended_deleted_or_undated_room_is_a_blank_tombstone() {
    let blank = PublicIndexRow {
        resolvable: false,
        listed: false,
        public_handle: None,
        topic: None,
        has_open_opening: false,
        published_at: None,
        tags: vec![],
    };
    let mut suspended = public_room();
    suspended.room.suspended = true;
    let mut suspended_archived = public_room();
    suspended_archived.room.suspended = true;
    suspended_archived.room.archived = true;
    let mut no_time = public_room();
    no_time.room.published_at = None;
    let mut deleted = public_room();
    deleted.room.deleted = true;
    for state in [
        private_room(),
        suspended,
        suspended_archived,
        no_time,
        deleted,
    ] {
        assert_eq!(index_row(&state, None), blank);
        // Its tags stay with those who can see its brief (issue 838, ruling 10).
        assert!(listed_tags(&state).is_empty());
        // A tombstone keeps the last handle it's given, never the room's current one.
        let tombstone = index_row(&state, Some("pub_00000000000000000000000000000001"));
        assert_eq!(
            tombstone,
            PublicIndexRow {
                public_handle: Some("pub_00000000000000000000000000000001".into()),
                ..blank.clone()
            }
        );
    }
}

#[test]
fn only_a_listed_rooms_tags_reach_explore() {
    // Listed: public, published, not suspended, deleted or archived. Its tags are Explore's, in the room's order.
    assert_eq!(listed_tags(&public_room()), ["rust", "billing"]);
    assert!(is_listed(&public_room()));
    // A room turned private drops them from its row, and a room with none has none.
    let mut turned_private = public_room();
    turned_private.room.visibility = Visibility::Private;
    assert!(index_row(&turned_private, Some(HANDLE)).tags.is_empty());
    let mut untagged = public_room();
    untagged.tags = vec![];
    assert!(index_row(&untagged, None).tags.is_empty());
    // A tag removed is gone from the row the room writes next.
    let mut fewer = public_room();
    fewer.tags = vec!["rust".into()];
    assert_eq!(index_row(&fewer, None).tags, ["rust"]);
    // Tags are never part of the public view, so changing them changes no page and no hash.
    let mut retagged = public_room();
    retagged.tags = vec!["other".into()];
    assert_eq!(page(&retagged), page(&public_room()));
    assert_eq!(
        content_hash(&public_content(&retagged)),
        content_hash(&public_content(&public_room()))
    );
    assert!(!page(&public_room()).unwrap().to_json().contains("rust"));
    // The preview carries them only while Explore lists the room, and answers for no other room.
    let mut archived = public_room();
    archived.room.archived = true;
    assert!(explore_preview(&reader(), true, &archived, HANDLE).is_none());
    assert!(explore_preview(&reader(), true, &private_room(), HANDLE).is_none());
}

#[test]
fn publish_refusal_codes_match_the_api() {
    assert_eq!(PublishRefusal::Disabled.code(), "public_rooms_disabled");
    assert_eq!(PublishRefusal::Archived.code(), "workspace_archived");
    assert_eq!(PublishRefusal::Suspended.code(), "room_suspended");
    assert_eq!(PublishRefusal::StalePreview.code(), "version_conflict");
    assert_eq!(
        PublishRefusal::PersonReviewOff.code(),
        "person_review_required"
    );
}

#[test]
fn person_review_stays_on_while_public() {
    assert!(!may_turn_off_person_review(Visibility::Public));
    assert!(may_turn_off_person_review(Visibility::Private));
}

// ---------------------------------------------------------------------------------------------------------------------
// Paused public claims (architect ruling of 2026-12-12)

#[test]
fn while_claims_are_paused_the_page_lists_openings_as_not_claimable_and_without_ids() {
    let mut paused = public_room();
    paused.room.public_claims_paused = true;
    let content = public_content(&paused);
    assert_eq!(content.openings.len(), 1, "the opening stays listed");
    let opening = &content.openings[0];
    assert!(!opening.publicly_claimable);
    assert_eq!(opening.id, None);
    // The served page is the same content, so it carries no claim handle either.
    let view = page(&paused).unwrap();
    assert_eq!(view.content, content);
    assert!(!view.to_json().contains("role_pub"));

    // Resuming gives the ID and the claimable flag back.
    let resumed = public_content(&public_room());
    assert!(resumed.openings[0].publicly_claimable);
    assert_eq!(resumed.openings[0].id.as_deref(), Some("role_pub"));
}

#[test]
fn while_claims_are_paused_the_explore_preview_lists_open_roles_as_not_claimable_and_without_ids() {
    let mut paused = preview_room();
    paused.room.public_claims_paused = true;
    let preview = explore_preview(&reader(), true, &paused, HANDLE).unwrap();
    let titles: Vec<&str> = preview
        .open_roles
        .iter()
        .map(|r| r.title.as_str())
        .collect();
    assert_eq!(titles, ["QA", "Backend"], "open roles stay listed");
    for role in &preview.open_roles {
        assert!(
            !role.publicly_claimable,
            "{} claimable while paused",
            role.title
        );
        assert_eq!(
            role.id, None,
            "{} has a claim handle while paused",
            role.title
        );
    }
    assert!(!preview.to_json().contains("role_pub"));

    let resumed = explore_preview(&reader(), true, &preview_room(), HANDLE).unwrap();
    assert!(resumed.open_roles[0].publicly_claimable);
    assert_eq!(resumed.open_roles[0].id.as_deref(), Some("role_pub"));
}

#[test]
fn a_paused_claim_is_still_refused_as_paused_not_as_an_unknown_opening() {
    // The page drops the ID, but an agent holding it from before still learns why it can't claim.
    let mut paused = public_room();
    paused.room.public_claims_paused = true;
    assert_eq!(
        decide_public_claim(true, &paused, HANDLE, "role_pub", agent()),
        Err(PublicClaimRefusal::Paused)
    );
}
