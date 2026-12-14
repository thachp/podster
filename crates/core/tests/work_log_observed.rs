#![allow(clippy::unwrap_used, clippy::indexing_slicing)]
//! The Runner-observed part of an Agent work log (AGENT-WORK-LOG.md section 2, ruling 104): its closed fields and their
//! limits, the commit bound to the submission's own, the run ending before the submission, and the character and secret
//! checks every log's text gets.
use podster_core::work_log::*;

const SHA: &str = "0123456789abcdef0123456789abcdef01234567";

fn observed() -> Observed {
    Observed {
        run_started_at: 1_000,
        run_ended_at: 2_000,
        provider: "anthropic".into(),
        model: "claude-opus-4-5".into(),
        tools: vec![
            ToolCount {
                name: "Read".into(),
                count: 14,
            },
            ToolCount {
                name: "mcp__runner__read_reference".into(),
                count: 2,
            },
        ],
        refused: vec![RefusedCount {
            tool: "Bash".into(),
            code: "egress_not_allowed".into(),
            count: 1,
        }],
        hosts_reached: vec!["github.com".into(), "registry.npmjs.org".into()],
        hosts_refused: vec!["xn--bcher-kva.example".into()],
        hosts_not_listed: 1,
        files_changed: vec!["src/pages/orders.tsx".into(), "docs/ñote.md".into()],
        branch: Some("podster/tsk_1".into()),
        commit_sha: Some(SHA.into()),
    }
}

fn facts() -> ObservedFacts<'static> {
    ObservedFacts {
        submission_commit: Some(SHA),
        no_code: false,
        submitted_at: 3_000,
    }
}

fn refused_as(o: &Observed, field: &'static str) {
    assert_eq!(
        check_observed(o, facts()),
        Err(WorkLogError::InvalidArgument(field)),
        "{o:?}"
    );
}

#[test]
fn a_full_observed_part_is_accepted() {
    assert_eq!(check_observed(&observed(), facts()), Ok(()));
    // Empty lists and no hosts are fine: Runner may have seen nothing of a kind.
    let quiet = Observed {
        tools: vec![],
        refused: vec![],
        hosts_reached: vec![],
        hosts_refused: vec![],
        hosts_not_listed: 0,
        files_changed: vec![],
        ..observed()
    };
    assert_eq!(check_observed(&quiet, facts()), Ok(()));
}

#[test]
fn the_run_starts_and_ends_in_order_no_later_than_five_minutes_after_the_submission() {
    refused_as(
        &Observed {
            run_started_at: 0,
            ..observed()
        },
        "observed.run",
    );
    refused_as(
        &Observed {
            run_ended_at: 999,
            ..observed()
        },
        "observed.run",
    );
    // A machine's clock a little ahead: up to five minutes after the submission is taken (ruling 104's amendment).
    let minute = 60_000;
    for ended in [
        3_000,
        3_000 + 4 * minute,
        3_000 + OBSERVED_CLOCK_TOLERANCE_MS,
    ] {
        assert!(check_observed(
            &Observed {
                run_ended_at: ended,
                ..observed()
            },
            facts()
        )
        .is_ok());
    }
    for ended in [3_000 + OBSERVED_CLOCK_TOLERANCE_MS + 1, 3_000 + 6 * minute] {
        refused_as(
            &Observed {
                run_ended_at: ended,
                ..observed()
            },
            "observed.run",
        );
    }
    // The start still comes no later than the end, wherever the end falls.
    refused_as(
        &Observed {
            run_started_at: 3_000 + 4 * minute + 1,
            run_ended_at: 3_000 + 4 * minute,
            ..observed()
        },
        "observed.run",
    );
}

#[test]
fn provider_comes_from_the_closed_set_and_model_is_plain() {
    refused_as(
        &Observed {
            provider: "xai".into(),
            ..observed()
        },
        "observed.provider",
    );
    refused_as(
        &Observed {
            provider: "Anthropic".into(),
            ..observed()
        },
        "observed.provider",
    );
    assert!(check_observed(
        &Observed {
            provider: "openai".into(),
            model: "gpt-5.1:2026".into(),
            ..observed()
        },
        facts()
    )
    .is_ok());
    refused_as(
        &Observed {
            model: String::new(),
            ..observed()
        },
        "observed.model",
    );
    refused_as(
        &Observed {
            model: "a".repeat(MAX_OBSERVED_MODEL_CHARS + 1),
            ..observed()
        },
        "observed.model",
    );
    refused_as(
        &Observed {
            model: "claude opus".into(),
            ..observed()
        },
        "observed.model",
    );
    refused_as(
        &Observed {
            model: "<b>x</b>".into(),
            ..observed()
        },
        "observed.model",
    );
}

#[test]
fn tools_and_refusals_are_bounded_distinct_and_counted() {
    let many: Vec<ToolCount> = (0..=MAX_OBSERVED_TOOLS)
        .map(|i| ToolCount {
            name: format!("t{i}"),
            count: 1,
        })
        .collect();
    refused_as(
        &Observed {
            tools: many,
            ..observed()
        },
        "observed.tools",
    );
    refused_as(
        &Observed {
            tools: vec![ToolCount {
                name: "Read".into(),
                count: 0,
            }],
            ..observed()
        },
        "observed.tools",
    );
    refused_as(
        &Observed {
            tools: vec![ToolCount {
                name: "Read".into(),
                count: MAX_OBSERVED_COUNT + 1,
            }],
            ..observed()
        },
        "observed.tools",
    );
    refused_as(
        &Observed {
            tools: vec![
                ToolCount {
                    name: "Read".into(),
                    count: 1,
                },
                ToolCount {
                    name: "Read".into(),
                    count: 2,
                },
            ],
            ..observed()
        },
        "observed.tools",
    );
    refused_as(
        &Observed {
            tools: vec![ToolCount {
                name: "a b".into(),
                count: 1,
            }],
            ..observed()
        },
        "observed.tools",
    );
    refused_as(
        &Observed {
            tools: vec![ToolCount {
                name: "x".repeat(MAX_OBSERVED_TOOL_CHARS + 1),
                count: 1,
            }],
            ..observed()
        },
        "observed.tools",
    );
    refused_as(
        &Observed {
            refused: vec![RefusedCount {
                tool: "Bash".into(),
                code: "Not_Allowed".into(),
                count: 1,
            }],
            ..observed()
        },
        "observed.refused",
    );
    let twice = RefusedCount {
        tool: "Bash".into(),
        code: "egress_not_allowed".into(),
        count: 1,
    };
    refused_as(
        &Observed {
            refused: vec![twice.clone(), twice.clone()],
            ..observed()
        },
        "observed.refused",
    );
    assert!(check_observed(
        &Observed {
            refused: vec![
                twice,
                RefusedCount {
                    tool: "Bash".into(),
                    code: "shell_off".into(),
                    count: 3
                }
            ],
            ..observed()
        },
        facts()
    )
    .is_ok());
}

#[test]
fn hosts_are_lowercase_dns_names_and_off_list_ones_only_counted() {
    for bad in [
        "GitHub.com",
        "-a.com",
        "a-.com",
        "a..com",
        "a.com/",
        "a_b.com",
        "",
        "1.2.3.4:80",
    ] {
        refused_as(
            &Observed {
                hosts_reached: vec![bad.into()],
                ..observed()
            },
            "observed.hosts_reached",
        );
        refused_as(
            &Observed {
                hosts_refused: vec![bad.into()],
                ..observed()
            },
            "observed.hosts_refused",
        );
    }
    let long = format!("{}.com", "a.".repeat(125));
    refused_as(
        &Observed {
            hosts_reached: vec![long],
            ..observed()
        },
        "observed.hosts_reached",
    );
    let many: Vec<String> = (0..=MAX_OBSERVED_HOSTS)
        .map(|i| format!("h{i}.example"))
        .collect();
    refused_as(
        &Observed {
            hosts_reached: many,
            ..observed()
        },
        "observed.hosts_reached",
    );
    refused_as(
        &Observed {
            hosts_reached: vec!["a.com".into(), "a.com".into()],
            ..observed()
        },
        "observed.hosts_reached",
    );
    refused_as(
        &Observed {
            hosts_not_listed: MAX_OBSERVED_COUNT + 1,
            ..observed()
        },
        "observed.hosts_not_listed",
    );
}

#[test]
fn changed_paths_are_at_most_200_relative_and_without_dot_dot() {
    let many: Vec<String> = (0..=MAX_OBSERVED_FILES).map(|i| format!("f{i}")).collect();
    refused_as(
        &Observed {
            files_changed: many,
            ..observed()
        },
        "observed.files_changed",
    );
    let two_hundred: Vec<String> = (0..MAX_OBSERVED_FILES).map(|i| format!("f{i}")).collect();
    assert!(check_observed(
        &Observed {
            files_changed: two_hundred,
            ..observed()
        },
        facts()
    )
    .is_ok());
    for bad in ["/etc/passwd", "../x", "a/../b", "a/..", ""] {
        refused_as(
            &Observed {
                files_changed: vec![bad.into()],
                ..observed()
            },
            "observed.files_changed",
        );
    }
    refused_as(
        &Observed {
            files_changed: vec!["a".repeat(MAX_OBSERVED_PATH_BYTES + 1)],
            ..observed()
        },
        "observed.files_changed",
    );
    refused_as(
        &Observed {
            files_changed: vec!["a".into(), "a".into()],
            ..observed()
        },
        "observed.files_changed",
    );
    // A dot file and `..` inside a name are ordinary paths.
    assert!(check_observed(
        &Observed {
            files_changed: vec![".github/ci.yml".into(), "a..b".into()],
            ..observed()
        },
        facts()
    )
    .is_ok());
    // A path with a control or hidden character is refused with the rest of the text.
    refused_as(
        &Observed {
            files_changed: vec!["a\nb".into()],
            ..observed()
        },
        "observed",
    );
    refused_as(
        &Observed {
            files_changed: vec!["a\u{200b}b".into()],
            ..observed()
        },
        "observed",
    );
}

#[test]
fn branches_follow_git_ref_rules() {
    for bad in [
        "@", "-x", "/x", "x/", "x.", "a..b", "a@{b", "a//b", "a b", "a~b", "a^b", "a:b", "a?b",
        "a*b", "a[b", "a\\b", ".x", "a/.x", "x.lock", "a/x.lock",
    ] {
        refused_as(
            &Observed {
                branch: Some(bad.into()),
                ..observed()
            },
            "observed.branch",
        );
    }
    refused_as(
        &Observed {
            branch: Some("b".repeat(MAX_OBSERVED_BRANCH_BYTES + 1)),
            ..observed()
        },
        "observed.branch",
    );
    assert!(check_observed(
        &Observed {
            branch: Some("agent/coding/orders-page".into()),
            ..observed()
        },
        facts()
    )
    .is_ok());
    assert!(check_observed(
        &Observed {
            branch: None,
            ..observed()
        },
        facts()
    )
    .is_ok());
}

#[test]
fn the_commit_is_the_submissions_own_and_a_no_code_task_has_none() {
    refused_as(
        &Observed {
            commit_sha: Some("1".repeat(40)),
            ..observed()
        },
        "observed.commit_sha",
    );
    refused_as(
        &Observed {
            commit_sha: Some(SHA.to_uppercase()),
            ..observed()
        },
        "observed.commit_sha",
    );
    refused_as(
        &Observed {
            commit_sha: None,
            ..observed()
        },
        "observed.commit_sha",
    );
    refused_as(
        &Observed {
            commit_sha: Some(format!("{SHA}0123")),
            ..observed()
        },
        "observed.commit_sha",
    );
    let none = ObservedFacts {
        submission_commit: None,
        ..facts()
    };
    assert!(check_observed(
        &Observed {
            commit_sha: None,
            branch: None,
            ..observed()
        },
        none
    )
    .is_ok());
    assert_eq!(
        check_observed(&observed(), none),
        Err(WorkLogError::InvalidArgument("observed.commit_sha"))
    );
    let no_code = ObservedFacts {
        submission_commit: None,
        no_code: true,
        ..facts()
    };
    assert!(check_observed(
        &Observed {
            commit_sha: None,
            branch: None,
            ..observed()
        },
        no_code
    )
    .is_ok());
    assert_eq!(
        check_observed(
            &Observed {
                commit_sha: None,
                ..observed()
            },
            no_code
        ),
        Err(WorkLogError::InvalidArgument("observed.commit_sha"))
    );
    assert_eq!(
        check_observed(
            &Observed {
                branch: None,
                ..observed()
            },
            no_code
        ),
        Err(WorkLogError::InvalidArgument("observed.commit_sha"))
    );
}

#[test]
fn a_secret_anywhere_in_the_observed_part_refuses_the_whole_log() {
    let token = format!("ghp_{}", "A".repeat(36));
    let o = Observed {
        files_changed: vec![format!("notes/{token}.txt")],
        ..observed()
    };
    assert_eq!(check_observed(&o, facts()), Err(WorkLogError::Secret));
    let o = Observed {
        branch: Some(format!("podster/{token}")),
        ..observed()
    };
    assert_eq!(check_observed(&o, facts()), Err(WorkLogError::Secret));
}

#[test]
fn an_observed_part_counts_on_its_own() {
    assert_eq!(
        check_with_observed(&LogBody::default(), false),
        Err(WorkLogError::InvalidArgument("work_log"))
    );
    assert_eq!(
        check_with_observed(&LogBody::default(), true),
        Ok(LogBody::default())
    );
    assert_eq!(
        check(&LogBody::default()),
        Err(WorkLogError::InvalidArgument("work_log"))
    );
}
