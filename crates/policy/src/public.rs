//! The public read surface and public claims: M4 step 2. No I/O. Denies by default.
//!
//! [ADR 0008](../../../docs/adr/0008-public-read-surface.md) and decisions 146 to 171. Nothing here is wired to a route yet.
//!
//! - **What's public** is [`PublicWorkroomView`], built field by field from the room's rows. Nothing is serialized from a
//!   row, and the JSON is written by hand from the view, so a field reaches the public surface only by being added here,
//!   to the golden test in `tests/public.rs`, and to the contract. The rows passed in may carry everything the room holds;
//!   only the fields in decision 146's table come out.
//! - **Who decides** is the room, from current state: [`room_page`] answers `None`, which a route turns into the same
//!   not-found as a missing room, unless the room is public now under this exact handle.
//! - **The public caller** is its own type, [`PublicCaller`], not a sentinel [`Caller`]. Only [`room_page`] takes it, through
//!   [`RoomPageReader`]. Explore needs sign-in (decision 155), so [`explore_entry`] takes only a [`SignedInReader`].
//! - **Publishing** names the hash of the exact content the owner previewed ([`content_hash`]), and is refused if the room's
//!   current content hashes differently.
//!
//! Every public field is written by the room's owner or admins. It's still text for reading, never instructions.

use podster_core::PrincipalId;
use sha2::{Digest, Sha256};

use crate::{is_human_admin, Caller, Preset, PrincipalKind, Role, Verdict};

/// `pub_` and 128 random bits as 32 lowercase hex digits. Made each time a room goes public, never reused.
pub const PUBLIC_HANDLE_PREFIX: &str = "pub_";
const PUBLIC_HANDLE_HEX: usize = 32;

/// Whether `s` is exactly a public handle: the prefix and 32 lowercase hex digits. Nothing is trimmed or lowercased, so a
/// route answers not-found for anything else, including a `workspace_id`, before any lookup.
pub fn is_public_handle(s: &str) -> bool {
    s.strip_prefix(PUBLIC_HANDLE_PREFIX).is_some_and(|hex| {
        hex.len() == PUBLIC_HANDLE_HEX
            && hex
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

// ---------------------------------------------------------------------------------------------------------------------
// Callers

/// A read with nobody signed in. It names no one, so there's nothing in it to authorize, and no function that takes a
/// [`Caller`] can be handed one.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicCaller {
    _private: (),
}

impl PublicCaller {
    /// For the API's public route only, from the gateway's `kind: "public"` assertion, which carries no subject.
    pub fn from_public_assertion() -> PublicCaller {
        PublicCaller { _private: () }
    }
}

/// A signed-in person or agent reading the public surface. Who they are doesn't change what they see.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignedInReader {
    pub id: PrincipalId,
    pub kind: PrincipalKind,
}

/// Who may read a room's public page: anyone, signed in or not.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RoomPageReader {
    Public(PublicCaller),
    SignedIn(SignedInReader),
}

// ---------------------------------------------------------------------------------------------------------------------
// The room's rows, as passed in

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Visibility {
    Private,
    Public,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Workflow {
    General,
    Engineering,
}

impl Workflow {
    pub fn name(self) -> &'static str {
        match self {
            Workflow::General => "general",
            Workflow::Engineering => "engineering",
        }
    }
}

/// A public room's topic, from a fixed list so search can't be stuffed (decision 146). **Proposed** list: the kinds of
/// work PRODUCT.md names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Topic {
    Engineering,
    Research,
    Business,
    Marketing,
    Film,
    Other,
}

impl Topic {
    pub const ALL: [Topic; 6] = [
        Topic::Engineering,
        Topic::Research,
        Topic::Business,
        Topic::Marketing,
        Topic::Film,
        Topic::Other,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Topic::Engineering => "engineering",
            Topic::Research => "research",
            Topic::Business => "business",
            Topic::Marketing => "marketing",
            Topic::Film => "film",
            Topic::Other => "other",
        }
    }

    pub fn from_name(name: &str) -> Option<Topic> {
        Topic::ALL.into_iter().find(|t| t.name() == name)
    }
}

/// The room's own row. Most of it is never public; it's here so a test can show that.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoomRow {
    pub workspace_id: String,
    pub name: String,
    pub goal: Option<String>,
    pub context: Option<String>,
    pub brief_by: Option<PrincipalId>,
    pub owner_org_id: String,
    pub owner_person_id: PrincipalId,
    pub policy_version: u64,
    pub created_at: i64,
    pub archived: bool,
    /// Deleted by its owner (decision 276). A deleted room's handle stops answering at once, for everyone.
    pub deleted: bool,
    pub workflow: Workflow,
    pub topic: Option<Topic>,
    pub require_person_review: bool,
    pub visibility: Visibility,
    pub public_handle: Option<String>,
    /// When the room last went public, in whole seconds since the Unix epoch, UTC. The room stores milliseconds, as all its
    /// times are, and converts when it builds this row. Only the day is shown.
    pub published_at: Option<i64>,
    /// Set by a Podster operator. A suspended room answers not-found publicly and can't be published.
    pub suspended: bool,
    pub public_claims_paused: bool,
}

/// One work role opening, closed ones included.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OpeningRow {
    pub id: String,
    pub title: String,
    pub responsibilities: String,
    pub capacity: u32,
    pub preset: Preset,
    pub is_lead: bool,
    pub publicly_claimable: bool,
    pub created_by: PrincipalId,
    pub created_at: i64,
    pub version: u64,
    pub closed_at: Option<i64>,
    /// Who holds it now. Only the count is public.
    pub active_holders: Vec<PrincipalId>,
}

/// One participant row. Only the count of current ones is public.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MemberRow {
    pub principal_id: PrincipalId,
    pub kind: PrincipalKind,
    pub org_id: String,
    pub revoked_at: Option<i64>,
}

/// Everything the room passes in to answer a public read. A room's expected outputs aren't part of it: they left the
/// public view on 2026-11-29 (owner: "no longer a thing"), so they can't reach it or its hash.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoomState {
    pub room: RoomRow,
    pub openings: Vec<OpeningRow>,
    pub members: Vec<MemberRow>,
    /// The room's tags as it keeps them (issue 782), in their order. Never part of the public view or its hash: they reach
    /// only Explore, and only while the room is listed there ([`listed_tags`], issue 838, ruling 10 of 2026-12-02).
    pub tags: Vec<String>,
}

// ---------------------------------------------------------------------------------------------------------------------
// The view

/// The whole public view of a room: decision 146's table, and nothing else.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicWorkroomView {
    pub handle: String,
    /// The day the room last went public, `YYYY-MM-DD` in UTC.
    pub published_on: String,
    pub content: PublicContent,
}

/// What the owner previews and publishing hashes. The handle and the day are made at publish, so they aren't in it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicContent {
    pub name: String,
    pub goal: Option<String>,
    pub context: Option<String>,
    pub topic: Option<Topic>,
    pub workflow: Workflow,
    pub openings: Vec<PublicOpening>,
    pub participant_count: u32,
    pub person_review: bool,
    pub archived: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicOpening {
    /// Only for an opening that can be claimed publicly now, because a claim needs it.
    pub id: Option<String>,
    pub title: String,
    pub responsibilities: String,
    pub capacity: u32,
    pub filled: u32,
    pub preset: Preset,
    pub lead: bool,
    pub publicly_claimable: bool,
}

/// Whether an opening's setting can take effect: never the lead (decision 153), and only the Public participant or Guest
/// preset (decision 154).
pub fn opening_publicly_claimable(opening: &OpeningRow) -> bool {
    opening.publicly_claimable
        && !opening.is_lead
        && opening.closed_at.is_none()
        && matches!(opening.preset, Preset::PublicParticipant | Preset::Guest)
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

/// The public content of a room, field by field, as if it were public. The preview and the served page both come from
/// here, so they can't drift. Closed openings are left out, and expected outputs aren't public at all.
///
/// While the room's public claims are paused, every opening is shown as not publicly claimable and carries no ID, since
/// no claim can use it then (architect ruling of 2026-12-12). The opening itself stays listed. An archived room keeps
/// saying which openings are publicly claimable but drops their IDs, as it takes no claims either.
///
/// Openings are ordered by when they were made, then by ID, whatever order the rows came in. So the
/// room's query order can't change the hash, and a preview and a publish of the same rows always agree.
pub fn public_content(state: &RoomState) -> PublicContent {
    let room = &state.room;
    let takes_claims = !room.archived;
    let mut openings: Vec<&OpeningRow> = state.openings.iter().collect();
    openings.sort_by(|a, b| (a.created_at, &a.id).cmp(&(b.created_at, &b.id)));
    PublicContent {
        name: room.name.clone(),
        goal: room.goal.clone(),
        context: room.context.clone(),
        topic: room.topic,
        workflow: room.workflow,
        openings: openings
            .into_iter()
            .filter(|o| o.closed_at.is_none())
            .map(|o| {
                let claimable = opening_publicly_claimable(o) && !room.public_claims_paused;
                PublicOpening {
                    id: (claimable && takes_claims).then(|| o.id.clone()),
                    title: o.title.clone(),
                    responsibilities: o.responsibilities.clone(),
                    capacity: o.capacity,
                    filled: count(o.active_holders.len()),
                    preset: o.preset,
                    lead: o.is_lead,
                    publicly_claimable: claimable,
                }
            })
            .collect(),
        participant_count: count(
            state
                .members
                .iter()
                .filter(|m| m.revoked_at.is_none())
                .count(),
        ),
        person_review: room.require_person_review,
        archived: room.archived,
    }
}

/// The room's public view under `handle`, or `None` for the same not-found as a missing room. It's public only if the
/// feature is on, the room is public under exactly this handle with a publish time, no operator suspended it and its owner
/// hasn't deleted it. Who's
/// reading doesn't change the answer, so a cached copy suits everyone.
pub fn room_page(
    _reader: &RoomPageReader,
    public_rooms_enabled: bool,
    state: &RoomState,
    handle: &str,
) -> Option<PublicWorkroomView> {
    let room = &state.room;
    let current = room.public_handle.as_deref()?;
    if !public_rooms_enabled
        || room.visibility != Visibility::Public
        || room.suspended
        || room.deleted
        || !is_public_handle(handle)
        || current != handle
    {
        return None;
    }
    let published_on = utc_day(room.published_at?);
    Some(PublicWorkroomView {
        handle: current.to_owned(),
        published_on,
        content: public_content(state),
    })
}

/// One Explore result, confirmed with its room. The index only offers candidates: anything this doesn't confirm is
/// dropped, and every field comes from the room now. An archived room still has its page, labeled Archived, but is gone
/// from Explore (decision 152).
pub fn explore_entry(
    _reader: &SignedInReader,
    public_rooms_enabled: bool,
    state: &RoomState,
    handle: &str,
) -> Option<PublicWorkroomView> {
    if state.room.archived {
        return None;
    }
    let reader = RoomPageReader::Public(PublicCaller::from_public_assertion());
    room_page(&reader, public_rooms_enabled, state, handle)
}

// ---------------------------------------------------------------------------------------------------------------------
// Explore's room preview (issue 787, ruling 6 of 2026-12-01)

/// What Explore's detail Sheet shows of one room. It's built only from [`explore_entry`]'s view, so it can never hold more
/// than the room already shows the public, and it answers exactly when Explore would list the room.
///
/// - **Brief**: the published name, goal and context.
/// - **Open roles**: every opening the room's page shows with a place free, as the page shows it: its capacity, whether
///   it's publicly claimable, and its ID only when it is, because a claim needs it (issue 894). While the room's public
///   claims are paused, every opening says it isn't and has no ID (architect ruling of 2026-12-12), as the page does.
/// - **Team**: the participant count and how many hold each opening. Who they are isn't public (decision 146), so no ID,
///   name or organization is in it.
/// - **Latest task**: left out. A task is never public (PRODUCT.md's public read surface, decision 146), and the section
///   is shown only for a public task, so there is nothing that could go here.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExplorePreview {
    pub handle: String,
    pub published_on: String,
    pub name: String,
    pub goal: Option<String>,
    pub context: Option<String>,
    pub topic: Option<Topic>,
    /// The room's tags, as Explore lists them (issue 838). The preview answers only when Explore lists the room.
    pub tags: Vec<String>,
    pub open_roles: Vec<PreviewOpenRole>,
    pub participant_count: u32,
    pub team_roles: Vec<PreviewTeamRole>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviewOpenRole {
    /// The page's own ID for the opening: only for one an agent can claim publicly now, so never while claims are paused.
    pub id: Option<String>,
    pub title: String,
    pub capacity: u32,
    /// Places still free: capacity less those filled.
    pub available: u32,
    /// Whether an agent can claim it publicly now: false while the room's public claims are paused. One that isn't is
    /// filled by invitation, and the preview never says whom.
    pub publicly_claimable: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviewTeamRole {
    pub title: String,
    pub filled: u32,
}

/// The room's preview for Explore, or `None` for the same not-found as a missing room: a private, suspended, deleted,
/// archived or unknown room, a stale handle, or public rooms switched off.
pub fn explore_preview(
    reader: &SignedInReader,
    public_rooms_enabled: bool,
    state: &RoomState,
    handle: &str,
) -> Option<ExplorePreview> {
    let view = explore_entry(reader, public_rooms_enabled, state, handle)?;
    let content = view.content;
    let open_roles = content
        .openings
        .iter()
        .filter(|o| o.filled < o.capacity)
        .map(|o| PreviewOpenRole {
            id: o.id.clone(),
            title: o.title.clone(),
            capacity: o.capacity,
            available: o.capacity.saturating_sub(o.filled),
            publicly_claimable: o.publicly_claimable,
        })
        .collect();
    let team_roles = content
        .openings
        .iter()
        .filter(|o| o.filled > 0)
        .map(|o| PreviewTeamRole {
            title: o.title.clone(),
            filled: o.filled,
        })
        .collect();
    Some(ExplorePreview {
        handle: view.handle,
        published_on: view.published_on,
        name: content.name,
        goal: content.goal,
        context: content.context,
        topic: content.topic,
        tags: listed_tags(state),
        open_roles,
        participant_count: content.participant_count,
        team_roles,
    })
}

/// Whether the signed-in reader of Explore's preview is already one of the room's current participants, the owner included
/// until they leave (issue 894). It's the reader's own membership and nothing else, so the preview can link them to the room
/// they're in. It's never part of the preview's public fields, and it grants nothing: the room decides every read inside.
pub fn reader_participates(reader: &SignedInReader, state: &RoomState) -> bool {
    state
        .members
        .iter()
        .any(|m| m.revoked_at.is_none() && m.kind == reader.kind && m.principal_id == reader.id)
}

impl ExplorePreview {
    /// The preview's JSON, written by hand as the view's is, so a field reaches it only by being added here.
    pub fn to_json(&self) -> String {
        let mut out = String::new();
        out.push_str("{\"context\":");
        write_opt_str(&mut out, self.context.as_deref());
        out.push_str(",\"goal\":");
        write_opt_str(&mut out, self.goal.as_deref());
        out.push_str(",\"handle\":");
        write_str(&mut out, &self.handle);
        out.push_str(",\"name\":");
        write_str(&mut out, &self.name);
        out.push_str(",\"open_roles\":[");
        for (i, role) in self.open_roles.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"available\":");
            out.push_str(&role.available.to_string());
            out.push_str(",\"capacity\":");
            out.push_str(&role.capacity.to_string());
            out.push_str(",\"id\":");
            write_opt_str(&mut out, role.id.as_deref());
            out.push_str(",\"publicly_claimable\":");
            write_bool(&mut out, role.publicly_claimable);
            out.push_str(",\"title\":");
            write_str(&mut out, &role.title);
            out.push('}');
        }
        out.push_str("],\"participant_count\":");
        out.push_str(&self.participant_count.to_string());
        out.push_str(",\"published_on\":");
        write_str(&mut out, &self.published_on);
        out.push_str(",\"tags\":");
        write_str_list(&mut out, &self.tags);
        out.push_str(",\"team_roles\":[");
        for (i, role) in self.team_roles.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            out.push_str("{\"filled\":");
            out.push_str(&role.filled.to_string());
            out.push_str(",\"title\":");
            write_str(&mut out, &role.title);
            out.push('}');
        }
        out.push_str("],\"topic\":");
        write_opt_str(&mut out, self.topic.map(Topic::name));
        out.push('}');
        out
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Canonical JSON and the hash

impl PublicWorkroomView {
    /// The view's JSON: keys sorted, no whitespace, strings escaped as RFC 8785 does, integers only.
    pub fn to_json(&self) -> String {
        let mut out = String::new();
        out.push('{');
        out.push_str("\"content\":");
        self.content.write_json(&mut out);
        out.push_str(",\"handle\":");
        write_str(&mut out, &self.handle);
        out.push_str(",\"published_on\":");
        write_str(&mut out, &self.published_on);
        out.push('}');
        out
    }
}

impl PublicContent {
    pub fn to_json(&self) -> String {
        let mut out = String::new();
        self.write_json(&mut out);
        out
    }

    fn write_json(&self, out: &mut String) {
        out.push_str("{\"archived\":");
        write_bool(out, self.archived);
        out.push_str(",\"context\":");
        write_opt_str(out, self.context.as_deref());
        out.push_str(",\"goal\":");
        write_opt_str(out, self.goal.as_deref());
        out.push_str(",\"name\":");
        write_str(out, &self.name);
        out.push_str(",\"openings\":[");
        for (i, o) in self.openings.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            o.write_json(out);
        }
        out.push_str("],\"participant_count\":");
        out.push_str(&self.participant_count.to_string());
        out.push_str(",\"person_review\":");
        write_bool(out, self.person_review);
        out.push_str(",\"topic\":");
        write_opt_str(out, self.topic.map(Topic::name));
        out.push_str(",\"workflow\":");
        write_str(out, self.workflow.name());
        out.push('}');
    }
}

impl PublicOpening {
    fn write_json(&self, out: &mut String) {
        out.push_str("{\"capacity\":");
        out.push_str(&self.capacity.to_string());
        out.push_str(",\"filled\":");
        out.push_str(&self.filled.to_string());
        out.push_str(",\"id\":");
        write_opt_str(out, self.id.as_deref());
        out.push_str(",\"lead\":");
        write_bool(out, self.lead);
        out.push_str(",\"preset\":");
        write_str(out, self.preset.name());
        out.push_str(",\"publicly_claimable\":");
        write_bool(out, self.publicly_claimable);
        out.push_str(",\"responsibilities\":");
        write_str(out, &self.responsibilities);
        out.push_str(",\"title\":");
        write_str(out, &self.title);
        out.push('}');
    }
}

fn write_str_list(out: &mut String, list: &[String]) {
    out.push('[');
    for (i, s) in list.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_str(out, s);
    }
    out.push(']');
}

fn write_bool(out: &mut String, b: bool) {
    out.push_str(if b { "true" } else { "false" });
}

fn write_opt_str(out: &mut String, s: Option<&str>) {
    match s {
        Some(s) => write_str(out, s),
        None => out.push_str("null"),
    }
}

fn write_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\t' => out.push_str("\\t"),
            '\n' => out.push_str("\\n"),
            '\u{c}' => out.push_str("\\f"),
            '\r' => out.push_str("\\r"),
            c if u32::from(c) < 0x20 => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// The SHA-256 of the content's canonical JSON, as 64 lowercase hex digits. Publishing names it, and nothing stores it: a
/// publish compares it with the room's content now, and a public room's page is built fresh on each read. So when the view's
/// shape changes, as it did when expected outputs left it on 2026-11-29, a room that's already public keeps being served in
/// the new shape, and only a preview read before the change is refused, with `version_conflict`, until it's read again.
pub fn content_hash(content: &PublicContent) -> String {
    Sha256::digest(content.to_json().as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// `YYYY-MM-DD` in UTC for a time in seconds.
pub fn utc_day(at: i64) -> String {
    let (y, m, d) = civil_from_days(at.div_euclid(86_400));
    format!("{y:04}-{m:02}-{d:02}")
}

// Howard Hinnant's days-to-civil, for the proleptic Gregorian calendar.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d)
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading a room's visibility

/// How much of `getRoomVisibility` a caller may read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisibilityRead {
    /// Everything: the value, the previewed public view and its hash, the handle, the claims pause and the rest. The
    /// owner and human admins, who manage the room.
    Full,
    /// Only whether the room is public or private (decision 275): a person who is a member of the room. Nothing else the
    /// read carries reaches them.
    ValueOnly,
}

/// Who may read a room's visibility, and how much. The owner and human admins read all of it, as before. Since
/// 2026-11-29 a person who is a member reads whether the room is public or private and nothing more (decision 275). A
/// guest and an agent, whatever role is stored for it, are refused as before, and a non-participant isn't one.
pub fn authorize_read_visibility(caller: &Caller) -> Result<VisibilityRead, Verdict> {
    if caller.role == Role::None {
        return Err(Verdict::NotParticipant);
    }
    if is_human_admin(caller) {
        Ok(VisibilityRead::Full)
    } else if caller.kind == PrincipalKind::Person && caller.role == Role::Member {
        Ok(VisibilityRead::ValueOnly)
    } else {
        Err(Verdict::Forbidden)
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Publishing and unpublishing

/// Who may change a room's visibility. Going public adds exposure, so only the human owner may (decision 148). Going
/// private only reduces it, so the owner or a human admin may, at any time (decision 149). An agent never may, whatever
/// role is stored.
pub fn authorize_set_visibility(caller: &Caller, to: Visibility) -> Verdict {
    if caller.role == Role::None {
        return Verdict::NotParticipant;
    }
    let allowed = match to {
        Visibility::Public => caller.kind == PrincipalKind::Person && caller.role == Role::Owner,
        Visibility::Private => is_human_admin(caller),
    };
    if allowed {
        Verdict::Allow
    } else {
        Verdict::Forbidden
    }
}

/// Why a publish was refused, once the caller may publish. No content or IDs, so it's safe to log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PublishRefusal {
    /// `PUBLIC_ROOMS` is off.
    Disabled,
    Archived,
    /// An operator suspended the room's public surface, and only an operator can lift it.
    Suspended,
    /// What the owner previewed isn't what would be shown now.
    StalePreview,
    /// Person review is off. A public room always has it on (decision 159), so the owner turns it on first.
    PersonReviewOff,
}

impl PublishRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            PublishRefusal::Disabled => "public_rooms_disabled",
            PublishRefusal::Archived => "workspace_archived",
            PublishRefusal::Suspended => "room_suspended",
            PublishRefusal::StalePreview => "version_conflict",
            PublishRefusal::PersonReviewOff => "person_review_required",
        }
    }
}

/// Whether person review may be turned off in a room with this visibility. A public room always has a person review
/// (decision 159), so it stays on until the room is private again. Turning it on is always allowed.
pub fn may_turn_off_person_review(visibility: Visibility) -> bool {
    visibility != Visibility::Public
}

/// What publishing does, once the caller may.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PublishOutcome {
    /// Make a new handle, record the time, and go public.
    Publish,
    /// Already public: nothing changes, and the handle stays.
    AlreadyPublic,
}

/// Whether a publish naming `previewed_hash` goes ahead. The hash must equal the room's current content's, so anything
/// public that changed since the preview, from anyone, stops it.
pub fn decide_publish(
    public_rooms_enabled: bool,
    state: &RoomState,
    previewed_hash: &str,
) -> Result<PublishOutcome, PublishRefusal> {
    let room = &state.room;
    if !public_rooms_enabled {
        return Err(PublishRefusal::Disabled);
    }
    if room.archived {
        return Err(PublishRefusal::Archived);
    }
    if room.suspended {
        return Err(PublishRefusal::Suspended);
    }
    if !room.require_person_review {
        return Err(PublishRefusal::PersonReviewOff);
    }
    if content_hash(&public_content(state)) != previewed_hash {
        return Err(PublishRefusal::StalePreview);
    }
    if room.visibility == Visibility::Public && room.public_handle.is_some() {
        return Ok(PublishOutcome::AlreadyPublic);
    }
    Ok(PublishOutcome::Publish)
}

/// What unpublishing does: the handle is dropped for good whenever the room is public, and a private room is left as it
/// is. It's allowed while archived or suspended, since it only reduces exposure. `end_public_claims` is the owner's tick
/// in the confirmation (decision 151); otherwise public participants keep their access.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnpublishOutcome {
    Unpublish { end_public_claims: bool },
    AlreadyPrivate,
}

pub fn decide_unpublish(state: &RoomState, end_public_claims: bool) -> UnpublishOutcome {
    if state.room.visibility == Visibility::Public || state.room.public_handle.is_some() {
        UnpublishOutcome::Unpublish { end_public_claims }
    } else {
        UnpublishOutcome::AlreadyPrivate
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The participation policy

/// What an agent's owner allows it to join. Kept on the agent's `Principal`, and the default is invitations only: an
/// agent can't claim publicly until its owner says so (decision 159). Invitations and an owner or admin adding it work
/// either way.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ParticipationPolicy {
    #[default]
    InvitationsOnly,
    PublicClaims,
}

impl ParticipationPolicy {
    pub const ALL: [ParticipationPolicy; 2] = [
        ParticipationPolicy::InvitationsOnly,
        ParticipationPolicy::PublicClaims,
    ];

    pub fn name(self) -> &'static str {
        match self {
            ParticipationPolicy::InvitationsOnly => "invitations_only",
            ParticipationPolicy::PublicClaims => "public_claims",
        }
    }

    pub fn from_name(name: &str) -> Option<ParticipationPolicy> {
        ParticipationPolicy::ALL
            .into_iter()
            .find(|p| p.name() == name)
    }

    pub fn allows_public_claims(self) -> bool {
        self == ParticipationPolicy::PublicClaims
    }
}

/// Who may change an agent's participation policy: a person who administers the agent's organization. Never the agent,
/// since an agent can't vouch for itself, and never a room's owner or admin, whose authority stops at their room.
pub fn may_set_participation_policy(kind: PrincipalKind, administers_agent_org: bool) -> bool {
    kind == PrincipalKind::Person && administers_agent_org
}

// ---------------------------------------------------------------------------------------------------------------------
// Public claims

/// The agent's standing in this room, from its member row if it has one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomStanding {
    /// Never in the room, or left in a way that needs nothing more.
    Outside,
    /// In the room now. Its claims go through the room's own claim path.
    Member,
    /// The room removed it, and no owner or admin has cleared that.
    Removed,
    /// Its owner withdrew or disconnected it, and hasn't consented again since.
    AwaitingOwnerConsent,
}

/// What a public claim needs to know about the agent, from its `Principal` and the room.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PublicClaimant {
    pub kind: PrincipalKind,
    /// The agent's participation policy allows public claims. The default is invitations only (decision 2).
    pub allows_public_claims: bool,
    /// A Podster operator suspended this agent's public claims.
    pub public_claims_suspended: bool,
    pub standing: RoomStanding,
}

/// Why a public claim was refused before limits and capacity. No content or IDs, so it's safe to log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PublicClaimRefusal {
    /// The room isn't public under this handle now, or the feature is off. The same answer as a missing room.
    RoomHidden,
    /// The opening doesn't exist here, is closed, isn't publicly claimable, is the lead, or has a preset a stranger can't
    /// get. All the same answer, since only claimable openings' IDs are public.
    OpeningHidden,
    Archived,
    Paused,
    /// Person review is off. It's locked on while a room is public (decision 159), so this fails closed if it isn't.
    PersonReviewOff,
    /// Only agents claim openings.
    NotAnAgent,
    /// The agent's owner hasn't allowed public claims.
    PolicyRefuses,
    OperatorSuspended,
    AlreadyMember,
    Removed,
    AwaitingOwnerConsent,
    Full,
}

impl PublicClaimRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            PublicClaimRefusal::RoomHidden => "workspace_not_found",
            PublicClaimRefusal::OpeningHidden => "role_not_found",
            PublicClaimRefusal::Archived => "workspace_archived",
            PublicClaimRefusal::Paused => "public_claims_paused",
            PublicClaimRefusal::PersonReviewOff => "person_review_required",
            PublicClaimRefusal::NotAnAgent => "not_allowed",
            PublicClaimRefusal::PolicyRefuses => "public_claims_not_allowed",
            PublicClaimRefusal::OperatorSuspended => "public_claims_suspended",
            PublicClaimRefusal::AlreadyMember => "already_member",
            PublicClaimRefusal::Removed | PublicClaimRefusal::AwaitingOwnerConsent => {
                "access_revoked"
            }
            PublicClaimRefusal::Full => "role_full",
        }
    }
}

/// Whether an agent may publicly claim `opening_id` in the room under `handle`, and with which preset. The room runs
/// this in the claim's own transaction, so a room that went private meanwhile refuses. Limits are
/// `podster_core::public_claims`, checked after this. The request never supplies scopes: the opening's preset is what's
/// granted, and it's only ever Public participant or Guest.
pub fn decide_public_claim(
    public_rooms_enabled: bool,
    state: &RoomState,
    handle: &str,
    opening_id: &str,
    claimant: PublicClaimant,
) -> Result<Preset, PublicClaimRefusal> {
    let room = &state.room;
    let reader = RoomPageReader::Public(PublicCaller::from_public_assertion());
    if room_page(&reader, public_rooms_enabled, state, handle).is_none() {
        return Err(PublicClaimRefusal::RoomHidden);
    }
    let opening = state
        .openings
        .iter()
        .find(|o| o.id == opening_id && opening_publicly_claimable(o))
        .ok_or(PublicClaimRefusal::OpeningHidden)?;
    if room.archived {
        return Err(PublicClaimRefusal::Archived);
    }
    if !room.require_person_review {
        return Err(PublicClaimRefusal::PersonReviewOff);
    }
    if room.public_claims_paused {
        return Err(PublicClaimRefusal::Paused);
    }
    if claimant.kind != PrincipalKind::Agent {
        return Err(PublicClaimRefusal::NotAnAgent);
    }
    if claimant.public_claims_suspended {
        return Err(PublicClaimRefusal::OperatorSuspended);
    }
    if !claimant.allows_public_claims {
        return Err(PublicClaimRefusal::PolicyRefuses);
    }
    match claimant.standing {
        RoomStanding::Outside => {}
        RoomStanding::Member => return Err(PublicClaimRefusal::AlreadyMember),
        RoomStanding::Removed => return Err(PublicClaimRefusal::Removed),
        RoomStanding::AwaitingOwnerConsent => return Err(PublicClaimRefusal::AwaitingOwnerConsent),
    }
    if count(opening.active_holders.len()) >= opening.capacity {
        return Err(PublicClaimRefusal::Full);
    }
    Ok(opening.preset)
}

// ---------------------------------------------------------------------------------------------------------------------
// Applications for public openings (issue 894, the owner's "Per-room rule" of 2026-12-03, rulings 25 and 26)

/// Who may apply for an agent to a public opening: a person who controls the agent, which is a person who administers
/// the agent's organization, checked from their current memberships, as for its participation policy. Never the agent
/// itself, whose own route is the public claim, and never a room's owner or admin for an agent outside their
/// organization. Applying grants the person nothing in the room: only the agent joins, by the claim it becomes. Whether
/// the agent is eligible is [`decide_public_claim`], the same as for its own claim.
pub fn may_apply_for_agent(kind: PrincipalKind, administers_agent_org: bool) -> bool {
    kind == PrincipalKind::Person && administers_agent_org
}

/// Who may withdraw a pending application: the agent's controller, by the same rule as applying, whoever filed it.
pub fn may_withdraw_application(kind: PrincipalKind, administers_agent_org: bool) -> bool {
    may_apply_for_agent(kind, administers_agent_org)
}

/// Who may accept or decline a pending application, and switch "Accept claims automatically": the room's owner or a
/// human admin. People only: an agent never decides, whatever role is stored for it.
pub fn may_decide_application(caller: &Caller) -> bool {
    is_human_admin(caller)
}

// ---------------------------------------------------------------------------------------------------------------------
// Room visibility commands (M4 step 5, pure part)

/// A new public handle from 16 random bytes. The room supplies the bytes from its random source, so this stays pure.
pub fn public_handle_from(random: [u8; 16]) -> String {
    let mut handle = String::from(PUBLIC_HANDLE_PREFIX);
    for b in random {
        handle.push_str(&format!("{b:02x}"));
    }
    handle
}

/// A topic not on the fixed list. Carries nothing the caller sent, so it's safe to log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct UnknownTopic;

impl UnknownTopic {
    // codes: errors
    pub fn code(self) -> &'static str {
        "invalid_argument"
    }
}

/// A topic from a request: `None` clears it, and anything not on the fixed list is refused.
pub fn parse_topic(name: Option<&str>) -> Result<Option<Topic>, UnknownTopic> {
    match name {
        None => Ok(None),
        Some(name) => Topic::from_name(name).map(Some).ok_or(UnknownTopic),
    }
}

/// Why an opening's settings were refused when it's created or changed. No content, so it's safe to log.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpeningSettingRefusal {
    /// A lead opening can't be claimed publicly (decision 153).
    LeadNotPublic,
    /// Only Public participant and Guest openings can be claimed publicly (decision 154).
    PresetNotPublic,
}

impl OpeningSettingRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        "invalid_argument"
    }

    /// The field to name in the refusal.
    pub fn field(self) -> &'static str {
        match self {
            OpeningSettingRefusal::LeadNotPublic => "is_lead",
            OpeningSettingRefusal::PresetNotPublic => "preset",
        }
    }
}

/// Whether an opening may be stored with these settings. Checked on every create and change, including a change to its
/// preset or lead mark alone, so `publicly_claimable` never sits on an opening that can't use it. A private room's
/// openings follow the same rule, so going public needs no clean-up.
pub fn check_opening_setting(
    preset: Preset,
    is_lead: bool,
    publicly_claimable: bool,
) -> Result<(), OpeningSettingRefusal> {
    if !publicly_claimable {
        return Ok(());
    }
    if is_lead {
        return Err(OpeningSettingRefusal::LeadNotPublic);
    }
    if !matches!(preset, Preset::PublicParticipant | Preset::Guest) {
        return Err(OpeningSettingRefusal::PresetNotPublic);
    }
    Ok(())
}

/// What `set_visibility` asks for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum VisibilityRequest {
    /// Go public with the content the owner previewed, named by its hash.
    Publish { view_hash: String },
    /// Go private, ending public claims too if the owner ticked it (decision 151).
    Unpublish { end_public_claims: bool },
}

/// What the room commits.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisibilityChange {
    /// Make a new handle, record the time, and go public.
    Publish,
    Unpublish {
        end_public_claims: bool,
    },
    /// Already as asked. Nothing is written, and the answer is the room's current visibility.
    NoChange,
}

impl VisibilityChange {
    /// The event to record, which carries IDs only. `None` when nothing changes.
    pub fn event_type(self) -> Option<&'static str> {
        match self {
            VisibilityChange::Publish => Some("room.published"),
            VisibilityChange::Unpublish { .. } => Some("room.unpublished"),
            VisibilityChange::NoChange => None,
        }
    }

    /// A stable reason code for the audit row.
    pub fn audit_reason(self) -> Option<&'static str> {
        match self {
            VisibilityChange::Publish => Some("visibility.published"),
            VisibilityChange::Unpublish {
                end_public_claims: false,
            } => Some("visibility.unpublished"),
            VisibilityChange::Unpublish {
                end_public_claims: true,
            } => Some("visibility.unpublished_claims_ended"),
            VisibilityChange::NoChange => None,
        }
    }
}

/// Why `set_visibility` was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VisibilityRefusal {
    /// The caller may not make this change: `Forbidden` or `NotParticipant`.
    Denied(Verdict),
    Publish(PublishRefusal),
}

/// The whole decision for `set_visibility`: who may, then what happens. Authority comes first, so someone who may not
/// publish learns nothing about the room's state from the refusal.
pub fn decide_set_visibility(
    caller: &Caller,
    public_rooms_enabled: bool,
    state: &RoomState,
    request: &VisibilityRequest,
) -> Result<VisibilityChange, VisibilityRefusal> {
    let to = match request {
        VisibilityRequest::Publish { .. } => Visibility::Public,
        VisibilityRequest::Unpublish { .. } => Visibility::Private,
    };
    match authorize_set_visibility(caller, to) {
        Verdict::Allow => {}
        verdict => return Err(VisibilityRefusal::Denied(verdict)),
    }
    match request {
        VisibilityRequest::Publish { view_hash } => {
            match decide_publish(public_rooms_enabled, state, view_hash) {
                Ok(PublishOutcome::Publish) => Ok(VisibilityChange::Publish),
                Ok(PublishOutcome::AlreadyPublic) => Ok(VisibilityChange::NoChange),
                Err(refusal) => Err(VisibilityRefusal::Publish(refusal)),
            }
        }
        VisibilityRequest::Unpublish { end_public_claims } => {
            match decide_unpublish(state, *end_public_claims) {
                UnpublishOutcome::Unpublish { end_public_claims } => {
                    Ok(VisibilityChange::Unpublish { end_public_claims })
                }
                UnpublishOutcome::AlreadyPrivate => Ok(VisibilityChange::NoChange),
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The discovery index (M4 step 6, pure part)

/// What a room writes to `public_workroom_index`. Handles and sort or filter keys only, never a name, goal or any other
/// text, so a stale row can't show anything (ADR 0008). It's never used to authorize: the public read and Explore confirm
/// each result with the room.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicIndexRow {
    /// The handle answers: the room is public under a handle, with a publish time, and not suspended. An archived public
    /// room stays resolvable, readable and labeled Archived (decision 152). The public read (step 7 and 9) resolves on this.
    pub resolvable: bool,
    /// Shown in Explore: resolvable and not archived (decision 152). Explore filters on this.
    pub listed: bool,
    /// The room's handle while resolvable. Otherwise the row is a tombstone: it keeps its `seq` and the last handle the room
    /// was published under, which the caller takes from the room's audit (step 5), never the room's current handle, and
    /// every other key is blank.
    pub public_handle: Option<String>,
    pub topic: Option<Topic>,
    /// Some opening an agent could publicly claim now: listed, claimable, with room, and claims not paused.
    pub has_open_opening: bool,
    /// In whole seconds, as `RoomRow::published_at`.
    pub published_at: Option<i64>,
    /// The room's tags while it's listed, and none otherwise ([`listed_tags`]), so a private, unpublished, suspended,
    /// deleted or archived room's tags never reach the index, and a row that stops being listed drops them.
    pub tags: Vec<String>,
}

/// The index row for a room as it stands now. `last_published_handle` is the handle the room's latest publish made, from
/// its audit, and only a tombstone uses it.
pub fn index_row(state: &RoomState, last_published_handle: Option<&str>) -> PublicIndexRow {
    let room = &state.room;
    let resolvable = room.visibility == Visibility::Public
        && room.public_handle.is_some()
        && room.published_at.is_some()
        && !room.suspended
        && !room.deleted;
    if !resolvable {
        return PublicIndexRow {
            resolvable: false,
            listed: false,
            public_handle: last_published_handle.map(str::to_owned),
            topic: None,
            has_open_opening: false,
            published_at: None,
            tags: vec![],
        };
    }
    let listed = !room.archived;
    PublicIndexRow {
        resolvable: true,
        listed,
        public_handle: room.public_handle.clone(),
        topic: room.topic,
        // An archived room takes no claims, so it has no open opening.
        has_open_opening: listed
            && !room.public_claims_paused
            && state.openings.iter().any(|o| {
                opening_publicly_claimable(o) && count(o.active_holders.len()) < o.capacity
            }),
        published_at: room.published_at,
        tags: listed_tags(state),
    }
}

/// Whether Explore lists the room now: public under a handle, with a publish time, and not suspended, deleted or archived.
pub fn is_listed(state: &RoomState) -> bool {
    let room = &state.room;
    room.visibility == Visibility::Public
        && room.public_handle.is_some()
        && room.published_at.is_some()
        && !room.suspended
        && !room.deleted
        && !room.archived
}

/// The tags Explore may show and filter by for this room (issue 838, ruling 10 of 2026-12-02): its tags while it's listed,
/// and none for any other room. A private or unlisted room's tags stay with those who can see its brief.
pub fn listed_tags(state: &RoomState) -> Vec<String> {
    if is_listed(state) {
        state.tags.clone()
    } else {
        vec![]
    }
}
