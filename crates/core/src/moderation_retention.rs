//! How long the `Moderation` object keeps reports and operator actions, and how many (the architect's ruling 120 of
//! 2026-12-16). No I/O: the object reads a table's count and its oldest closed rows, and this decides which go.
//!
//! - A row is kept [`RETENTION_MS`] (400 days) after it closed.
//! - A table holds at most [`MAX_ROWS`] (10,000). Past that, the oldest closed rows go first, even inside their 400 days.
//! - An open row is never removed, even past the cap: the table then stays over it until rows close.
//! - One pass removes at most [`PRUNE_BATCH`] rows from a table, so a pass stays short; the next pass takes the rest.
//! - A pass runs at most once every [`PASS_EVERY_MS`] (an hour), see [`pass_due`].
//! - Rows the object never offers (an operator action on a report still kept, a payout record on a person) are left out
//!   of the count the cap is measured against, so they can't push younger rows that may go out early.
//!
//! What "closed" means for each table is the object's to read from its own rows and say here as [`Closure`]. A rerun
//! over what a pass left decides nothing more for the same `now`, so a pass that is repeated removes nothing twice.

/// How long a closed report or operator action is kept after it closed: 400 days.
pub const RETENTION_MS: i64 = 400 * 24 * 60 * 60 * 1000;
/// The most rows one table keeps while its oldest rows are closed.
pub const MAX_ROWS: u64 = 10_000;
/// The most rows one pass removes from one table.
pub const PRUNE_BATCH: usize = 100;
/// The least time between two passes: an hour.
pub const PASS_EVERY_MS: i64 = 60 * 60 * 1000;

/// Whether a pass is due at `now`, given when the last one ran, if one has since the object started. A clock that went
/// back since the last pass waits until it is an hour past that pass again.
pub fn pass_due(last: Option<i64>, now: i64) -> bool {
    last.is_none_or(|at| now.saturating_sub(at) >= PASS_EVERY_MS)
}

/// Whether a row is closed, and when.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Closure {
    Open,
    Closed { at: i64 },
}

/// How a report closed, as the operators' queue says it (ruling 125): by an operator's close without action, or by an
/// action on it (a room's suspension or lifting by report). Nothing more: never who closed it or why.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClosedBy {
    Close,
    Action,
}

impl ClosedBy {
    /// The name the queue shows. The latest `done` operator action naming the report decides: its action `close` is a
    /// close, any other is an action.
    pub fn of_action(action: &str) -> ClosedBy {
        if action == "close" {
            ClosedBy::Close
        } else {
            ClosedBy::Action
        }
    }

    // codes: reasons
    pub fn code(self) -> &'static str {
        match self {
            ClosedBy::Close => "close",
            ClosedBy::Action => "action",
        }
    }
}

/// Why an operator's close of a report was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CloseRefusal {
    /// The report is already closed: by an earlier close, or by an action on it that ended `done`.
    ReportClosed,
}

impl CloseRefusal {
    // codes: errors
    pub fn code(self) -> &'static str {
        match self {
            CloseRefusal::ReportClosed => "report_closed",
        }
    }
}

/// A report's closure from the operator actions that name it, each as `(outcome, ended_at)`: closed at the latest end of
/// one that ended `done` (a close, or a suspension or lifting by report), and open when none did. A refused action
/// (`refused_…`), one whose outcome was lost (`unknown`) and one still `pending` leave it open. The same rule as the
/// retention pass's and the queue's reads.
pub fn report_closure<'a>(actions: impl IntoIterator<Item = (&'a str, Option<i64>)>) -> Closure {
    actions
        .into_iter()
        .filter_map(|(outcome, ended)| ended.filter(|_| outcome == "done"))
        .max()
        .map_or(Closure::Open, |at| Closure::Closed { at })
}

/// Whether an operator may close a report without action (ruling 125, MODERATION-CLOSE-REPORT.md), given its closure as
/// the object reads it from its own rows: the latest `done` operator action naming it, a close or an action by report.
/// Only an open report may be closed, so a close is never recorded twice and there is no reopening. A report whose only
/// actions were refused, or whose outcome was lost, is still open and may be closed.
pub fn may_close(closure: Closure) -> Result<(), CloseRefusal> {
    match closure {
        Closure::Open => Ok(()),
        Closure::Closed { .. } => Err(CloseRefusal::ReportClosed),
    }
}

/// One row a pass may remove: its key in its table, and whether it is closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Candidate {
    pub seq: i64,
    pub closure: Closure,
}

/// What one table's pass removes: the rows' keys, oldest closed first, and how many of them were still inside their
/// 400 days, removed only because the table was over the cap.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prune {
    pub seqs: Vec<i64>,
    pub early: usize,
}

/// The rows to remove from one table now, oldest closed first, at most `batch` of them.
///
/// `total` is every row of the table that may ever be removed, open ones included; rows the object never offers are
/// left out of it, so they never count toward the cap. `candidates` are the rows the object offers, in any
/// order; open ones among them are never chosen. The ones chosen are every closed row past its 400 days, and, while the
/// table would still hold more than [`MAX_ROWS`], the oldest closed rows after them. Ties in closing time go to the
/// lower `seq`, the older row.
pub fn to_prune(total: u64, candidates: &[Candidate], now: i64, batch: usize) -> Prune {
    let mut closed: Vec<(i64, i64)> = candidates
        .iter()
        .filter_map(|c| match c.closure {
            Closure::Closed { at } => Some((at, c.seq)),
            Closure::Open => None,
        })
        .collect();
    closed.sort_unstable();
    closed.dedup();
    let cutoff = now.saturating_sub(RETENTION_MS);
    let expired = closed.iter().take_while(|(at, _)| *at <= cutoff).count();
    let over_cap = usize::try_from(total.saturating_sub(MAX_ROWS)).unwrap_or(usize::MAX);
    let take = expired.max(over_cap).min(closed.len()).min(batch);
    Prune {
        seqs: closed.iter().take(take).map(|(_, seq)| *seq).collect(),
        early: take.saturating_sub(expired),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 2_000_000_000_000;

    fn seqs(total: u64, rows: &[Candidate], now: i64, batch: usize) -> Vec<i64> {
        to_prune(total, rows, now, batch).seqs
    }

    fn closed(seq: i64, at: i64) -> Candidate {
        Candidate {
            seq,
            closure: Closure::Closed { at },
        }
    }

    fn open(seq: i64) -> Candidate {
        Candidate {
            seq,
            closure: Closure::Open,
        }
    }

    #[test]
    fn removes_closed_rows_exactly_past_400_days() {
        let edge = NOW - RETENTION_MS;
        let rows = [
            closed(1, edge - 1),
            closed(2, edge),
            closed(3, edge + 1),
            closed(4, NOW),
        ];
        assert_eq!(seqs(4, &rows, NOW, PRUNE_BATCH), vec![1, 2]);
        // A millisecond earlier, the row closed exactly 400 days before is still inside its time.
        assert_eq!(seqs(4, &rows, NOW - 1, PRUNE_BATCH), vec![1]);
    }

    #[test]
    fn never_removes_an_open_row_by_age_or_by_cap() {
        let rows = [open(1), open(2), closed(3, NOW)];
        assert_eq!(
            seqs(3, &rows, NOW + 10 * RETENTION_MS, PRUNE_BATCH),
            vec![3]
        );
        // Far past the cap with only open rows offered, nothing goes.
        let open_only = [open(1), open(2)];
        assert!(seqs(MAX_ROWS + 500, &open_only, NOW, PRUNE_BATCH).is_empty());
    }

    #[test]
    fn past_the_cap_removes_the_oldest_closed_rows_first_even_inside_400_days() {
        // Two over the cap: the two oldest closed rows go, whatever their seq or the order they were offered in.
        let rows = [
            closed(5, NOW - 10),
            open(1),
            closed(9, NOW - 30),
            closed(7, NOW - 20),
        ];
        assert_eq!(seqs(MAX_ROWS + 2, &rows, NOW, PRUNE_BATCH), vec![9, 7]);
        // At the cap exactly, nothing inside its time goes.
        assert!(seqs(MAX_ROWS, &rows, NOW, PRUNE_BATCH).is_empty());
        // Ties in closing time go to the older row.
        let tied = [closed(8, NOW), closed(3, NOW)];
        assert_eq!(seqs(MAX_ROWS + 1, &tied, NOW, PRUNE_BATCH), vec![3]);
    }

    #[test]
    fn age_and_cap_together_take_the_larger_count() {
        let old = NOW - RETENTION_MS - 1;
        let rows = [closed(1, old), closed(2, NOW - 3), closed(3, NOW - 2)];
        // One expired, two over the cap: two go.
        assert_eq!(seqs(MAX_ROWS + 2, &rows, NOW, PRUNE_BATCH), vec![1, 2]);
        // One expired, none over: one goes.
        assert_eq!(seqs(MAX_ROWS, &rows, NOW, PRUNE_BATCH), vec![1]);
    }

    #[test]
    fn one_pass_removes_at_most_its_batch() {
        let old = NOW - RETENTION_MS - 1;
        let rows: Vec<Candidate> = (0..250).map(|n| closed(n, old + n)).collect();
        let first = seqs(250, &rows, NOW + 1_000, PRUNE_BATCH);
        assert_eq!(first, (0..100).collect::<Vec<_>>());
        assert_eq!(seqs(MAX_ROWS * 2, &rows, NOW, 7).len(), 7);
        assert!(seqs(MAX_ROWS * 2, &rows, NOW, 0).is_empty());
    }

    #[test]
    fn a_rerun_over_what_a_pass_left_removes_nothing_twice() {
        let old = NOW - RETENTION_MS - 1;
        let mut rows: Vec<Candidate> = (0..5).map(|n| closed(n, old)).collect();
        rows.push(closed(10, NOW));
        let first = seqs(6, &rows, NOW, PRUNE_BATCH);
        assert_eq!(first, vec![0, 1, 2, 3, 4]);
        let left: Vec<Candidate> = rows
            .iter()
            .copied()
            .filter(|c| !first.contains(&c.seq))
            .collect();
        assert!(seqs(1, &left, NOW, PRUNE_BATCH).is_empty());
    }

    #[test]
    fn counts_the_rows_removed_inside_their_400_days() {
        let old = NOW - RETENTION_MS - 1;
        let rows = [closed(1, old), closed(2, NOW - 3), closed(3, NOW - 2)];
        // One expired, three over the cap: two go early.
        assert_eq!(
            to_prune(MAX_ROWS + 3, &rows, NOW, PRUNE_BATCH),
            Prune {
                seqs: vec![1, 2, 3],
                early: 2
            }
        );
        // Only by age: none early.
        assert_eq!(to_prune(MAX_ROWS, &rows, NOW, PRUNE_BATCH).early, 0);
        // A batch that stops among the expired rows takes none early.
        assert_eq!(to_prune(MAX_ROWS + 3, &rows, NOW, 1).early, 0);
        assert_eq!(to_prune(MAX_ROWS + 3, &rows, NOW, 2).early, 1);
    }

    #[test]
    fn a_pass_is_due_first_and_then_an_hour_after_the_last() {
        assert!(pass_due(None, NOW));
        assert!(!pass_due(Some(NOW), NOW));
        assert!(!pass_due(Some(NOW), NOW + PASS_EVERY_MS - 1));
        assert!(pass_due(Some(NOW), NOW + PASS_EVERY_MS));
        // A clock that went back waits.
        assert!(!pass_due(Some(NOW), NOW - 1));
    }

    #[test]
    fn only_an_open_report_may_be_closed() {
        let closed = Err(CloseRefusal::ReportClosed);
        // Open: never acted on.
        assert_eq!(may_close(report_closure([])), Ok(()));
        // Closed by an earlier close, or by a suspension or lifting by report, that ended done.
        assert_eq!(
            report_closure([("done", Some(NOW))]),
            Closure::Closed { at: NOW }
        );
        assert_eq!(may_close(report_closure([("done", Some(NOW))])), closed);
        // Refused only, or lost only (unknown, or still pending): still open.
        assert_eq!(
            may_close(report_closure([
                ("refused_409", Some(NOW)),
                ("refused_404", Some(NOW + 1))
            ])),
            Ok(())
        );
        assert_eq!(
            may_close(report_closure([("unknown", Some(NOW)), ("pending", None)])),
            Ok(())
        );
        // A done action among refused and lost ones closes it, at the latest done end.
        assert_eq!(
            report_closure([
                ("done", Some(NOW - 5)),
                ("refused_409", Some(NOW + 9)),
                ("done", Some(NOW)),
                ("pending", None)
            ]),
            Closure::Closed { at: NOW }
        );
        // A done row with no end isn't one the object writes; it doesn't close anything.
        assert_eq!(report_closure([("done", None)]), Closure::Open);
        assert_eq!(CloseRefusal::ReportClosed.code(), "report_closed");
    }

    #[test]
    fn the_queue_says_only_whether_a_close_or_an_action_closed_a_report() {
        assert_eq!(ClosedBy::of_action("close"), ClosedBy::Close);
        assert_eq!(ClosedBy::of_action("suspend"), ClosedBy::Action);
        assert_eq!(ClosedBy::of_action("lift"), ClosedBy::Action);
        assert_eq!(ClosedBy::Close.code(), "close");
        assert_eq!(ClosedBy::Action.code(), "action");
    }

    #[test]
    fn a_row_offered_twice_is_chosen_once() {
        let old = NOW - RETENTION_MS - 1;
        let rows = [closed(1, old), closed(1, old)];
        assert_eq!(seqs(2, &rows, NOW, PRUNE_BATCH), vec![1]);
    }
}
