//! Why a field was refused, beside `invalid_argument` (issue 870): the field's name, a stable rule code and a fixed
//! sentence. A rule says what the field must be, never what was sent, so nothing a caller wrote is echoed back.

/// The rule a refused field broke. A number it carries is the limit the field has, never a measure of what was sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FieldRule {
    /// Missing, or not a string.
    Required,
    /// Present, but of the wrong type.
    WrongType,
    /// Missing, or not a whole number of 0 or more.
    WholeNumber,
    /// Not a whole number of 1 or more.
    PositiveWholeNumber,
    /// Longer than its limit, in bytes.
    TooLong(usize),
    /// Blank, or longer than its limit, in bytes.
    Text(usize),
    /// More items than the limit.
    TooMany(usize),
    /// Not an `https://` link with a host and no user part, no spaces and within its limit, in bytes.
    HttpsLink(usize),
    /// A submission with no link, no file and no note that isn't blank.
    NothingSubmitted,
    /// A linked task's submission without its commit or, while managed repositories are on, its pull request.
    RequiredForLinkedRepository,
    /// Not a full commit ID.
    FullCommitSha,
    /// Sent for a no-code task, which names no commit and no pull request (the owner's ruling of 2026-12-03).
    NotForNoCodeTask,
    /// `no_code` on a task in a room with no linked repository, where there's no code to leave out (2026-12-03).
    NeedsLinkedRepository,
    /// No deliverable label where one is needed (issue 977): a new task in a room that requires a deliverable, an update
    /// taking a task's labels away there, or a deliverable text with no label beside it.
    DeliverableRequired,
    /// A deliverable label that isn't a code on the fixed list (issue 977).
    DeliverableTypeUnknown,
    /// A deliverable whose labels include `other` without the text that describes it (issue 977).
    DeliverableTextRequired,
}

impl FieldRule {
    /// The stable rule code.
    pub fn name(self) -> &'static str {
        match self {
            FieldRule::Required => "required",
            FieldRule::WrongType => "wrong_type",
            FieldRule::WholeNumber => "whole_number",
            FieldRule::PositiveWholeNumber => "positive_whole_number",
            FieldRule::TooLong(_) => "too_long",
            FieldRule::Text(_) => "text",
            FieldRule::TooMany(_) => "too_many",
            FieldRule::HttpsLink(_) => "https_link",
            FieldRule::NothingSubmitted => "nothing_submitted",
            FieldRule::RequiredForLinkedRepository => "required_for_linked_repository",
            FieldRule::FullCommitSha => "full_commit_sha",
            FieldRule::NotForNoCodeTask => "not_for_no_code_task",
            FieldRule::NeedsLinkedRepository => "needs_linked_repository",
            FieldRule::DeliverableRequired => "deliverable_required",
            FieldRule::DeliverableTypeUnknown => "deliverable_type_unknown",
            FieldRule::DeliverableTextRequired => "deliverable_text_required",
        }
    }

    /// The limit the rule names, if it names one.
    pub fn max(self) -> Option<usize> {
        match self {
            FieldRule::TooLong(max)
            | FieldRule::Text(max)
            | FieldRule::TooMany(max)
            | FieldRule::HttpsLink(max) => Some(max),
            _ => None,
        }
    }

    /// A fixed sentence for the rule. `max` in the details gives any limit it mentions.
    pub fn sentence(self) -> &'static str {
        match self {
            FieldRule::Required => "Required, as a string.",
            FieldRule::WrongType => "Has the wrong type for this field.",
            FieldRule::WholeNumber => "Required, as a whole number of 0 or more.",
            FieldRule::PositiveWholeNumber => "Must be a whole number of 1 or more.",
            FieldRule::TooLong(_) => "Too long: at most `max` bytes of UTF-8.",
            FieldRule::Text(_) => "Must be text that isn't blank, of at most `max` bytes of UTF-8.",
            FieldRule::TooMany(_) => "Links and files together are at most `max`.",
            FieldRule::HttpsLink(_) => "Must be an https:// link with a host, no user part and no spaces, of at most `max` bytes.",
            FieldRule::NothingSubmitted => "A submission needs at least one link, one file or a note that isn't blank.",
            FieldRule::RequiredForLinkedRepository => "Required because this task has a linked repository: every submission to it names the commit to review (commit_sha, a full commit ID), and while managed repositories are on its open pull request too (pr_number), even a submission that is only a note. Only a task its creator marked no code is submitted without them.",
            FieldRule::FullCommitSha => "Must be a full commit ID: 40 or 64 lower-case hex digits.",
            FieldRule::NotForNoCodeTask => "Not taken for a no-code task: its work is a note, links or files, never a commit or a pull request, so leave this field out.",
            FieldRule::NeedsLinkedRepository => "Only a task in a room with a linked repository that's ready can be marked no code.",
            FieldRule::DeliverableRequired => "Needs at least one deliverable code: this room requires a deliverable on new tasks and keeps a task's once it has one, and a deliverable's text needs a code beside it.",
            FieldRule::DeliverableTypeUnknown => "Must be codes from the fixed list: pull_request, mockup, decision, document, task_plan, code_review, test_report, note or other.",
            FieldRule::DeliverableTextRequired => "Required when the deliverable includes other: say what to hand in and where.",
        }
    }
}
