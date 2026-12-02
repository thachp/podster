//! Sending a task's reviewed commit to the person's own repository as a pull request (issue 741, EXISTING-REPO.md section
//! 5, which is proposed; slice E7). No I/O.
//!
//! In a room whose link is a working copy (`source: upstream`), `merge_task` keeps its name, its request and every rule it
//! decides by, and its job sends rather than merges: the merge App makes `podster/pr/<task_id>` on the copy at the reviewed
//! commit, and only that commit, and the upstream App opens a pull request from it into the upstream's default branch. The
//! person merges it on GitHub. What the job may conclude from each answer is decided here:
//!
//! - **The branch.** Its name comes from the task's ID alone ([`pr_branch`]). A branch already there at the reviewed commit
//!   is this send's own from an earlier pass; at any other commit it is `commit_changed`, and the way on is a follow-up task
//!   ([`ref_step`]). The copy's `podster/pr/*` ruleset keeps every token but the merge App's off it.
//! - **The text.** Podster fixes the title and the body: the task's title and links to the room and the task, each cut to a
//!   length, with every `@` and `#` made inert so nothing mentions anyone or links an issue on the person's repository
//!   ([`neutralize`], [`pull_title`], [`pull_body`]). A title is room content, never an instruction.
//! - **The pull request.** One a task: an earlier pass's, found by its head, is adopted only if it is from the copy at the
//!   reviewed commit into the default branch ([`adoptable`]). A closed one is final for its task, and a merged one too
//!   ([`observe_transition`]).
//! - **Observing it.** GitHub's webhooks would only nudge; Podster reads the pull request with its own token, once an hour
//!   while it's open ([`observe_due_at`]), and records what it saw with the time.

use crate::repositories::valid_commit_sha;

/// What a send asks the upstream App's token for: to open a pull request, and nothing else. GitHub adds Metadata read to
/// every token, so it is asked for too, and nothing else is accepted back. No push, no merge: those need Contents write.
pub const UPSTREAM_SEND_PERMISSIONS: [(&str, &str); 2] =
    [("metadata", "read"), ("pull_requests", "write")];

/// What a read of the pull request asks for: to read it, and nothing else.
pub const UPSTREAM_OBSERVE_PERMISSIONS: [(&str, &str); 2] =
    [("metadata", "read"), ("pull_requests", "read")];

/// Every branch a send makes on the copy is under this, which the copy's `podster/pr/*` ruleset keeps to the merge App.
pub const PR_BRANCH_PREFIX: &str = "podster/pr/";

/// The longest title, in characters. GitHub allows 256.
pub const MAX_TITLE_CHARS: usize = 120;
/// The longest body, in characters.
pub const MAX_BODY_CHARS: usize = 1_000;
/// How often an open pull request is read. A read that can't be made waits as long.
pub const OBSERVE_INTERVAL_MS: i64 = 60 * 60 * 1000;
/// How many of a room's open pull requests one alarm reads. The rest wait for the next.
pub const MAX_OBSERVED_PER_ALARM: usize = 2;

/// The reason a send ends `merge.failed` when the upstream App's installation no longer reaches the repository.
pub const UPSTREAM_ACCESS_LOST: &str = "upstream_access_lost";
/// The reason when the repository is gone: a token was minted for it, and then GitHub said it isn't there.
pub const UPSTREAM_GONE: &str = "upstream_gone";
/// The reason when the repository is archived, so no pull request can open on it.
pub const UPSTREAM_ARCHIVED: &str = "upstream_archived";
/// The reason when a pull request from the send's head is there that isn't exactly Podster's own: someone else opened
/// it, or it isn't from the send's branch at the reviewed commit into the default branch. It's never adopted, and no
/// second one is opened.
pub const UPSTREAM_PR_CONFLICT: &str = "upstream_pr_conflict";

/// The branch a task's send makes on the copy, `podster/pr/<task_id>`, or `None` for an ID that isn't plain enough to be
/// part of a branch name. Nothing but the task's ID goes into it.
pub fn pr_branch(task_id: &str) -> Option<String> {
    let plain = !task_id.is_empty()
        && task_id.len() <= 64
        && task_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    plain.then(|| format!("{PR_BRANCH_PREFIX}{task_id}"))
}

/// Room text made inert for GitHub: every `@` and `#` becomes its full-width form, so nothing can mention or notify anyone,
/// or link an issue or a pull request; `GH-` before a digit, GitHub's other issue reference, gets a non-breaking hyphen;
/// control characters and line breaks become spaces, and runs of space one; and `github.com` loses its link
/// ([`unlink_github`]), so an issue's or a pull request's URL is no cross-reference either. What's left reads the same to
/// a person.
pub fn neutralize(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    // Bidirectional and invisible format characters go first, so nothing hidden between two characters can keep a
    // reference from being seen below, and nothing reorders what a person reads.
    let chars: Vec<char> = text.chars().filter(|c| !invisible(*c)).collect();
    let mut last_space = true;
    for (at, &c) in chars.iter().enumerate() {
        let c = match c {
            '@' => '\u{FF20}',
            '#' => '\u{FF03}',
            '-' if at >= 2
                && chars
                    .get(at - 2)
                    .is_some_and(|g| g.eq_ignore_ascii_case(&'g'))
                && chars
                    .get(at - 1)
                    .is_some_and(|h| h.eq_ignore_ascii_case(&'h'))
                && chars.get(at + 1).is_some_and(char::is_ascii_digit) =>
            {
                '\u{2011}'
            }
            c if c.is_control() || c.is_whitespace() => ' ',
            c => c,
        };
        if c == ' ' {
            if !last_space {
                out.push(' ');
            }
            last_space = true;
        } else {
            out.push(c);
            last_space = false;
        }
    }
    unlink_github(out.trim_end())
}

/// Every `github.com` in room text, in any case, with its dot made full-width: GitHub autolinks an issue's or a pull
/// request's URL (`https://github.com/<owner>/<repo>/issues/<n>`, `/pull/<n>`, `www.github.com/…`) as a cross-reference
/// on that issue's timeline, as it does `owner/repo#n`, so a task title could otherwise reach any repository. The text
/// still reads the same.
fn unlink_github(text: &str) -> String {
    const HOST: &str = "github.com";
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut from = 0;
    while let Some(found) = lower.get(from..).and_then(|rest| rest.find(HOST)) {
        let at = from + found;
        // `github` is ASCII in both strings, so the byte offsets agree.
        out.push_str(text.get(from..at + 6).unwrap_or_default());
        out.push('\u{FF0E}');
        from = at + 7;
    }
    out.push_str(text.get(from..).unwrap_or_default());
    out
}

/// Whether a character is a bidirectional control or an invisible format character, which a title never keeps: the
/// embeddings, overrides and isolates (U+202A to U+202E, U+2066 to U+2069), the marks and zero-width characters
/// (U+200B to U+200F, U+2060 to U+2064), the byte order mark, the soft hyphen and the Mongolian vowel separator.
fn invisible(c: char) -> bool {
    matches!(c,
        '\u{200B}'..='\u{200F}'
        | '\u{202A}'..='\u{202E}'
        | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{2069}'
        | '\u{FEFF}'
        | '\u{00AD}'
        | '\u{180E}')
}

/// At most `max` characters, the last of them an ellipsis when it was cut.
fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut kept: String = text.chars().take(max.saturating_sub(1)).collect();
    kept = kept.trim_end().to_string();
    kept.push('…');
    kept
}

/// The pull request's title: the task's title, made inert and cut to [`MAX_TITLE_CHARS`]. A title with nothing left in it
/// says only where it came from.
pub fn pull_title(task_title: &str) -> String {
    let title = neutralize(task_title);
    if title.is_empty() {
        return "Podster task".to_string();
    }
    cut(&title, MAX_TITLE_CHARS)
}

/// The pull request's body: a fixed sentence and the links to the room and the task, made inert and cut to
/// [`MAX_BODY_CHARS`]. The links come from the deployment's own address and the room's IDs, never from a request; without
/// an address there are none. Nothing an agent or a person wrote is in it.
pub fn pull_body(room_link: Option<&str>, task_link: Option<&str>) -> String {
    let mut body = String::from(
        "Sent from Podster: a reviewed change from a task in a Podster workroom. Podster doesn't merge it; you do, under your own rules.",
    );
    if let Some(room) = room_link {
        body.push_str("\n\nWorkroom: ");
        body.push_str(&neutralize(room));
    }
    if let Some(task) = task_link {
        body.push_str("\nTask: ");
        body.push_str(&neutralize(task));
    }
    cut(&body, MAX_BODY_CHARS)
}

/// What to do about the branch on the copy, from what a read of it found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefStep {
    /// It isn't there: make it at the reviewed commit.
    Create,
    /// It's there at the reviewed commit, from an earlier pass: go on.
    Holds,
    /// It's there at another commit: the send ends `commit_changed`, and nothing is moved.
    CommitChanged,
}

/// Decides [`RefStep`] from the branch's head as read (`None` when it isn't there). A head that isn't a commit ID is never
/// the reviewed commit.
pub fn ref_step(existing: Option<&str>, reviewed: &str) -> RefStep {
    match existing {
        None => RefStep::Create,
        Some(head) if valid_commit_sha(head) && head == reviewed => RefStep::Holds,
        Some(_) => RefStep::CommitChanged,
    }
}

/// A pull request's state on the person's repository, as Podster records it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpstreamPrState {
    Open,
    Merged,
    Closed,
}

impl UpstreamPrState {
    pub fn name(self) -> &'static str {
        match self {
            UpstreamPrState::Open => "open",
            UpstreamPrState::Merged => "merged",
            UpstreamPrState::Closed => "closed",
        }
    }

    pub fn from_name(name: &str) -> Option<UpstreamPrState> {
        [
            UpstreamPrState::Open,
            UpstreamPrState::Merged,
            UpstreamPrState::Closed,
        ]
        .into_iter()
        .find(|s| s.name() == name)
    }

    /// GitHub's `state` and `merged`, read: closed is merged only when GitHub says so. Anything else can't be read.
    pub fn from_github(state: &str, merged: Option<bool>) -> Option<UpstreamPrState> {
        match (state, merged) {
            ("open", _) => Some(UpstreamPrState::Open),
            ("closed", Some(true)) => Some(UpstreamPrState::Merged),
            ("closed", Some(false)) => Some(UpstreamPrState::Closed),
            _ => None,
        }
    }

    /// The event recorded when a read first finds it so.
    pub fn event(self) -> &'static str {
        match self {
            UpstreamPrState::Open => "upstream_pr.opened",
            UpstreamPrState::Merged => "upstream_pr.merged",
            UpstreamPrState::Closed => "upstream_pr.closed",
        }
    }
}

/// Where a read takes a recorded pull request: `Some` with a new state to record, or `None` when only the time of the read
/// changes. Only an open one moves. A closed one is final for its task, and a merged one is too: a pull request GitHub
/// reopens after Podster read it closed isn't followed, and the way on is a follow-up task.
pub fn observe_transition(from: UpstreamPrState, seen: UpstreamPrState) -> Option<UpstreamPrState> {
    match (from, seen) {
        (UpstreamPrState::Open, UpstreamPrState::Merged | UpstreamPrState::Closed) => Some(seen),
        _ => None,
    }
}

/// Whether a recorded pull request is still read.
pub fn observed_again(state: UpstreamPrState) -> bool {
    state == UpstreamPrState::Open
}

/// When an open pull request is next read: an interval after the last read that worked, and never sooner than an interval
/// after the last attempt, whatever came of it.
pub fn observe_due_at(observed_at: i64, last_attempt_at: Option<i64>) -> i64 {
    observed_at
        .saturating_add(OBSERVE_INTERVAL_MS)
        .max(last_attempt_at.map_or(i64::MIN, |at| at.saturating_add(OBSERVE_INTERVAL_MS)))
}

/// A pull request on the person's repository, as a list or a read of it shows it: IDs, a commit ID, the base's name and
/// the state. Never its title, body or author.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FoundPull {
    pub number: i64,
    pub head_repo_id: Option<i64>,
    /// The head's branch name, kept only to compare with the send's own.
    pub head_ref: Option<String>,
    pub head_sha: String,
    pub base_ref: Option<String>,
    pub state: UpstreamPrState,
    /// Who opened it, as GitHub names them, kept only to compare with the upstream App's own bot.
    pub author_login: Option<String>,
    /// Whether GitHub says its author is a bot (`user.type` `Bot`).
    pub author_is_bot: bool,
}

/// What a send's pull request must be, exactly, for Podster to record one it finds as its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ours<'a> {
    /// The working copy, which is the head's repository.
    pub copy_id: i64,
    /// `podster/pr/<task_id>`, the head's branch.
    pub branch: &'a str,
    /// The reviewed commit, the head's commit.
    pub commit: &'a str,
    /// The upstream's default branch, the base.
    pub default_branch: &'a str,
    /// The upstream App's own bot, `<slug>[bot]` from GitHub's answer about the App itself ([`bot_login`]).
    pub bot_login: &'a str,
}

/// The login GitHub shows for an App's bot, `<slug>[bot]`, or `None` for a slug that isn't one: lowercase letters,
/// digits and hyphens.
pub fn bot_login(slug: &str) -> Option<String> {
    let plain = !slug.is_empty()
        && slug.len() <= 100
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    plain.then(|| format!("{slug}[bot]"))
}

/// Whether a pull request found by its head is this send's own, by every fact at once: from the copy's
/// `podster/pr/<task_id>` at the reviewed commit, into the upstream's default branch, opened by the upstream App's bot.
/// Anyone can open a pull request on a public repository from a public fork's branch, so one from that head that someone
/// else opened, or at another commit, into another base or from another branch, is never adopted.
pub fn adoptable(found: &FoundPull, ours: &Ours) -> bool {
    found.head_repo_id == Some(ours.copy_id)
        && found.head_ref.as_deref() == Some(ours.branch)
        && found.head_sha == ours.commit
        && found.base_ref.as_deref() == Some(ours.default_branch)
        && found.author_is_bot
        && found.author_login.as_deref() == Some(ours.bot_login)
}

/// What a list of pull requests by the send's head comes to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Listed {
    /// One that is exactly this send's own ([`adoptable`]), the newest: an earlier pass opened it.
    Ours(FoundPull),
    /// None is, and at least one other is there from that head: the send opens no second one and ends
    /// [`UPSTREAM_PR_CONFLICT`].
    Conflict,
    /// Nothing from that head: the send may open one.
    Empty,
}

/// Judges a list of pull requests by the send's head.
pub fn judge_listed(found: &[FoundPull], ours: &Ours) -> Listed {
    match found
        .iter()
        .filter(|pull| adoptable(pull, ours))
        .max_by_key(|pull| pull.number)
    {
        Some(pull) => Listed::Ours(pull.clone()),
        None if found.is_empty() => Listed::Empty,
        None => Listed::Conflict,
    }
}

/// What the call to open the pull request came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Opened {
    /// `201`, with its number.
    Made(i64),
    /// `422`: GitHub says it can't be made as asked, as it does when one from that head is already open. The list is read
    /// again for it.
    Refused,
    /// Anything else: nothing to go on, and the next pass tries again.
    NotMade,
}

/// Reads the open call's status and the number it answered with.
pub fn classify_open(status: Option<u16>, number: Option<i64>) -> Opened {
    match (status, number) {
        (Some(201), Some(number)) if number > 0 => Opened::Made(number),
        (Some(422), _) => Opened::Refused,
        _ => Opened::NotMade,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    #[test]
    fn the_branch_is_the_task_id_under_the_prefix_and_nothing_else() {
        assert_eq!(
            pr_branch("tsk_01ABC-x").as_deref(),
            Some("podster/pr/tsk_01ABC-x")
        );
        for odd in ["", "a/b", "a..b", "a b", "tsk@1", &"x".repeat(65)] {
            assert_eq!(pr_branch(odd), None, "{odd}");
        }
    }

    #[test]
    fn every_mention_and_reference_is_made_inert() {
        let made = neutralize("Fix @alice's bug, closes #12 and GH-7 and org/repo#3, cc @org/team");
        assert!(!made.contains('@') && !made.contains('#'), "{made}");
        assert!(!made.to_ascii_lowercase().contains("gh-7"), "{made}");
        assert!(made.contains("＠alice") && made.contains("＃12") && made.contains("GH\u{2011}7"));
        // A hyphen anywhere else stays.
        assert_eq!(neutralize("high-level gh-pages"), "high-level gh-pages");
        // A GitHub issue or pull request URL is no longer one GitHub links, in any case or form.
        for url in [
            "see https://github.com/acme/app/issues/7",
            "HTTPS://GitHub.COM/acme/app/pull/8/files",
            "www.github.com/acme/app/issues/9",
        ] {
            let made = neutralize(url);
            assert!(!made.to_ascii_lowercase().contains("github.com"), "{made}");
            assert!(made.contains('\u{FF0E}'), "{made}");
        }
        assert_eq!(neutralize("github.com"), "github\u{FF0E}com");
        // Bidirectional and invisible format characters are dropped, and can't hide a reference from the rest.
        assert_eq!(
            neutralize("a\u{202E}b\u{2066}c\u{2069}d\u{200B}e\u{200D}f\u{FEFF}g\u{2060}h\u{00AD}i"),
            "abcdefghi"
        );
        assert_eq!(neutralize("GH\u{200B}-7"), "GH\u{2011}7");
        assert_eq!(neutralize("git\u{200B}hub.com"), "github\u{FF0E}com");
        assert_eq!(neutralize("githubXcom gh"), "githubXcom gh");
        // Line breaks and control characters become one space, and the ends are trimmed.
        assert_eq!(neutralize("  a\n\n\tb\u{7}c  "), "a b c");
    }

    #[test]
    fn the_title_and_body_are_capped_and_fixed() {
        let title = pull_title(&format!("@x {}", "y".repeat(500)));
        assert_eq!(title.chars().count(), MAX_TITLE_CHARS);
        assert!(title.ends_with('…') && title.starts_with('＠'));
        assert_eq!(pull_title(" \n "), "Podster task");
        let body = pull_body(
            Some("https://app.example/w/ws_1"),
            Some("https://app.example/w/ws_1/tasks/t#1"),
        );
        assert!(body.contains("Workroom: https://app.example/w/ws_1") && body.contains("Task: "));
        assert!(!body.contains('#') && !body.contains('@'));
        assert!(pull_body(None, None).chars().count() <= MAX_BODY_CHARS);
        let long = "z".repeat(5_000);
        assert_eq!(pull_body(Some(&long), None).chars().count(), MAX_BODY_CHARS);
    }

    #[test]
    fn a_branch_at_another_commit_is_commit_changed() {
        assert_eq!(ref_step(None, A), RefStep::Create);
        assert_eq!(ref_step(Some(A), A), RefStep::Holds);
        assert_eq!(ref_step(Some(B), A), RefStep::CommitChanged);
        assert_eq!(ref_step(Some("main"), "main"), RefStep::CommitChanged);
    }

    #[test]
    fn a_closed_or_merged_pull_request_is_final() {
        use UpstreamPrState::*;
        assert_eq!(observe_transition(Open, Merged), Some(Merged));
        assert_eq!(observe_transition(Open, Closed), Some(Closed));
        assert_eq!(observe_transition(Open, Open), None);
        for from in [Merged, Closed] {
            for seen in [Open, Merged, Closed] {
                assert_eq!(observe_transition(from, seen), None);
            }
            assert!(!observed_again(from));
        }
        assert!(observed_again(Open));
        assert_eq!(
            UpstreamPrState::from_github("closed", Some(true)),
            Some(Merged)
        );
        assert_eq!(UpstreamPrState::from_github("closed", None), None);
        for state in [Open, Merged, Closed] {
            assert_eq!(UpstreamPrState::from_name(state.name()), Some(state));
        }
    }

    #[test]
    fn reads_wait_an_interval_after_the_last_read_and_the_last_attempt() {
        assert_eq!(observe_due_at(1_000, None), 1_000 + OBSERVE_INTERVAL_MS);
        assert_eq!(
            observe_due_at(1_000, Some(5_000)),
            5_000 + OBSERVE_INTERVAL_MS
        );
        assert_eq!(
            observe_due_at(9_000, Some(5_000)),
            9_000 + OBSERVE_INTERVAL_MS
        );
    }

    #[test]
    fn only_a_pull_request_exactly_ours_is_adopted_and_any_other_is_a_conflict() {
        const BRANCH: &str = "podster/pr/tsk_1";
        const BOT: &str = "podster-upstream[bot]";
        let ours = Ours {
            copy_id: 9,
            branch: BRANCH,
            commit: A,
            default_branch: "main",
            bot_login: BOT,
        };
        let pull = |number| FoundPull {
            number,
            head_repo_id: Some(9),
            head_ref: Some(BRANCH.to_string()),
            head_sha: A.to_string(),
            base_ref: Some("main".to_string()),
            state: UpstreamPrState::Open,
            author_login: Some(BOT.to_string()),
            author_is_bot: true,
        };
        assert!(adoptable(&pull(1), &ours));
        let others = [
            FoundPull {
                head_repo_id: Some(8),
                ..pull(2)
            },
            FoundPull {
                head_ref: Some("podster/pr/tsk_2".into()),
                ..pull(3)
            },
            FoundPull {
                head_sha: B.to_string(),
                ..pull(4)
            },
            FoundPull {
                base_ref: Some("dev".into()),
                ..pull(5)
            },
            // Someone else opened it from the same head.
            FoundPull {
                author_login: Some("mallory".into()),
                author_is_bot: false,
                ..pull(6)
            },
            // A user named like the bot isn't the bot.
            FoundPull {
                author_is_bot: false,
                ..pull(7)
            },
            FoundPull {
                author_login: Some("other-app[bot]".into()),
                ..pull(8)
            },
        ];
        for other in &others {
            assert!(!adoptable(other, &ours), "{other:?}");
        }
        assert_eq!(judge_listed(&others, &ours), Listed::Conflict);
        assert_eq!(judge_listed(&[], &ours), Listed::Empty);
        let mut mixed = others.to_vec();
        mixed.push(pull(11));
        mixed.push(pull(10));
        assert_eq!(judge_listed(&mixed, &ours), Listed::Ours(pull(11)));
        assert_eq!(bot_login("podster-upstream").as_deref(), Some(BOT));
        for odd in ["", "Podster", "a b", "x[bot]", "a/b"] {
            assert_eq!(bot_login(odd), None, "{odd}");
        }
        assert_eq!(classify_open(Some(201), Some(12)), Opened::Made(12));
        assert_eq!(classify_open(Some(201), None), Opened::NotMade);
        assert_eq!(classify_open(Some(422), None), Opened::Refused);
        for status in [None, Some(403), Some(404), Some(500)] {
            assert_eq!(classify_open(status, Some(1)), Opened::NotMade);
        }
    }
}
