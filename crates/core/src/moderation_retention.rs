//! How long the `Moderation` object keeps reports and operator actions, and how many (the architect's ruling 120 of
//! 2026-12-16). No I/O: the object reads a table's count and its oldest closed rows, and this decides which go.
//!
//! - A row is kept [`RETENTION_MS`] (400 days) after it closed.
//! - A table holds at most [`MAX_ROWS`] (10,000). Past that, the oldest closed rows go first, even inside their 400 days.
//! - An open row is never removed, even past the cap: the table then stays over it until rows close.
//! - One pass removes at most [`PRUNE_BATCH`] rows from a table, so a pass stays short; the next pass takes the rest.
//!
//! What "closed" means for each table is the object's to read from its own rows and say here as [`Closure`]. A rerun
//! over what a pass left decides nothing more for the same `now`, so a pass that is repeated removes nothing twice.

/// How long a closed report or operator action is kept after it closed: 400 days.
pub const RETENTION_MS: i64 = 400 * 24 * 60 * 60 * 1000;
/// The most rows one table keeps while its oldest rows are closed.
pub const MAX_ROWS: u64 = 10_000;
/// The most rows one pass removes from one table.
pub const PRUNE_BATCH: usize = 100;

/// Whether a row is closed, and when.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Closure {
    Open,
    Closed { at: i64 },
}

/// One row a pass may remove: its key in its table, and whether it is closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Candidate {
    pub seq: i64,
    pub closure: Closure,
}

/// The rows to remove from one table now, oldest closed first, at most `batch` of them.
///
/// `total` is every row the table holds, open ones included. `candidates` are the rows the object offers, in any
/// order; open ones among them are never chosen. The ones chosen are every closed row past its 400 days, and, while the
/// table would still hold more than [`MAX_ROWS`], the oldest closed rows after them. Ties in closing time go to the
/// lower `seq`, the older row.
pub fn to_prune(total: u64, candidates: &[Candidate], now: i64, batch: usize) -> Vec<i64> {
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
    closed.iter().take(take).map(|(_, seq)| *seq).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 2_000_000_000_000;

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
        assert_eq!(to_prune(4, &rows, NOW, PRUNE_BATCH), vec![1, 2]);
        // A millisecond earlier, the row closed exactly 400 days before is still inside its time.
        assert_eq!(to_prune(4, &rows, NOW - 1, PRUNE_BATCH), vec![1]);
    }

    #[test]
    fn never_removes_an_open_row_by_age_or_by_cap() {
        let rows = [open(1), open(2), closed(3, NOW)];
        assert_eq!(
            to_prune(3, &rows, NOW + 10 * RETENTION_MS, PRUNE_BATCH),
            vec![3]
        );
        // Far past the cap with only open rows offered, nothing goes.
        let open_only = [open(1), open(2)];
        assert!(to_prune(MAX_ROWS + 500, &open_only, NOW, PRUNE_BATCH).is_empty());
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
        assert_eq!(to_prune(MAX_ROWS + 2, &rows, NOW, PRUNE_BATCH), vec![9, 7]);
        // At the cap exactly, nothing inside its time goes.
        assert!(to_prune(MAX_ROWS, &rows, NOW, PRUNE_BATCH).is_empty());
        // Ties in closing time go to the older row.
        let tied = [closed(8, NOW), closed(3, NOW)];
        assert_eq!(to_prune(MAX_ROWS + 1, &tied, NOW, PRUNE_BATCH), vec![3]);
    }

    #[test]
    fn age_and_cap_together_take_the_larger_count() {
        let old = NOW - RETENTION_MS - 1;
        let rows = [closed(1, old), closed(2, NOW - 3), closed(3, NOW - 2)];
        // One expired, two over the cap: two go.
        assert_eq!(to_prune(MAX_ROWS + 2, &rows, NOW, PRUNE_BATCH), vec![1, 2]);
        // One expired, none over: one goes.
        assert_eq!(to_prune(MAX_ROWS, &rows, NOW, PRUNE_BATCH), vec![1]);
    }

    #[test]
    fn one_pass_removes_at_most_its_batch() {
        let old = NOW - RETENTION_MS - 1;
        let rows: Vec<Candidate> = (0..250).map(|n| closed(n, old + n)).collect();
        let first = to_prune(250, &rows, NOW + 1_000, PRUNE_BATCH);
        assert_eq!(first, (0..100).collect::<Vec<_>>());
        assert_eq!(to_prune(MAX_ROWS * 2, &rows, NOW, 7).len(), 7);
        assert!(to_prune(MAX_ROWS * 2, &rows, NOW, 0).is_empty());
    }

    #[test]
    fn a_rerun_over_what_a_pass_left_removes_nothing_twice() {
        let old = NOW - RETENTION_MS - 1;
        let mut rows: Vec<Candidate> = (0..5).map(|n| closed(n, old)).collect();
        rows.push(closed(10, NOW));
        let first = to_prune(6, &rows, NOW, PRUNE_BATCH);
        assert_eq!(first, vec![0, 1, 2, 3, 4]);
        let left: Vec<Candidate> = rows
            .iter()
            .copied()
            .filter(|c| !first.contains(&c.seq))
            .collect();
        assert!(to_prune(1, &left, NOW, PRUNE_BATCH).is_empty());
    }

    #[test]
    fn a_row_offered_twice_is_chosen_once() {
        let old = NOW - RETENTION_MS - 1;
        let rows = [closed(1, old), closed(1, old)];
        assert_eq!(to_prune(2, &rows, NOW, PRUNE_BATCH), vec![1]);
    }
}
