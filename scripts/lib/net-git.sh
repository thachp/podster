# Bounds for the git calls that reach the network (fetch, push, ls-remote), sourced by scripts/merge-queue and
# scripts/deploy-staging. On 2026-12-09, after a Mac slept, an SSH `git fetch` inside the merge queue hung for over two
# hours and the queue stalled with no message. Each call here gets SSH keepalives and a connect timeout, a stall limit
# for HTTPS, and a watchdog that ends it at a deadline. Works in bash 3.2, and needs no `timeout` command.
#
#   net_git_init REPO     once: reads REPO's core.sshCommand, so the keepalives are added to the user's own SSH command
#   net_git_once CMD...   runs CMD (a network git call) once, bounded; returns its exit code, or 124 when it timed out
#   net_git CMD...        net_git_once, tried a second time only when the first timed out
#
# On a failure, net_git_problem says what happened in words: "git fetch timed out after 300 s, twice", or "git push
# timed out after 300 s, then its retry failed (exit 1)".
# PODSTER_GIT_DEADLINE sets the deadline in whole seconds (300 by default); the self-tests set a short one.

net_git_deadline=${PODSTER_GIT_DEADLINE:-300}
case "$net_git_deadline" in '' | *[!0-9]* | 0) net_git_deadline=300 ;; esac
net_git_problem=
net_git_ssh=
net_git_ready=false

net_git_init() { # net_git_init REPO
  local base=${GIT_SSH_COMMAND:-}
  net_git_ready=true
  if [ -z "$base" ]; then
    # GIT_SSH alone names a program that takes no options; it is left as it is, with the watchdog as the only bound.
    if [ -n "${GIT_SSH:-}" ]; then net_git_ssh=; return 0; fi
    base=$(git -C "$1" config --get core.sshCommand 2> /dev/null || true)
  fi
  net_git_ssh="${base:-ssh} -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ConnectTimeout=20"
}

net_git_tree() { # net_git_tree PID: the process and everything under it, children before parents
  local child
  for child in $(pgrep -P "$1" 2> /dev/null); do net_git_tree "$child"; done
  echo "$1"
}

net_git_ident() { # net_git_ident PID: the process's start time and command, or nothing once it is gone
  ps -o lstart= -o command= -p "$1" 2> /dev/null || true
}

net_git_end() { # net_git_end PID...: TERM to each tree, then KILL to whatever of it is left a moment later
  local pid i seen tree=() idents=() roots=() root_idents=() left=()
  for pid in "$@"; do
    [ -n "$pid" ] || continue
    roots+=("$pid")
    root_idents+=("$(net_git_ident "$pid")")
    tree+=($(net_git_tree "$pid"))
  done
  [ "${#tree[@]}" -gt 0 ] || return 0
  # Each one's start time and command, read before the TERM, so the KILL pass can tell it from a new process the
  # system gave the same PID once it ended.
  for pid in "${tree[@]}"; do idents+=("$(net_git_ident "$pid")"); done
  # The trees are collected before the TERM, so the KILL below still finds a child whose parent the TERM ended.
  kill -TERM "${tree[@]}" 2> /dev/null || true
  /bin/sleep 1
  # A process the TERM ended is reaped, and its PID can be reused by an unrelated process within that second. So the
  # KILL goes only to one still running (kill -0) whose start time and command are still the ones read before the TERM.
  # The parent isn't compared: a child whose parent the TERM ended has a new parent, and is the one this pass is for.
  # One that changed its command in that second (an exec) is left, having had the TERM.
  for i in "${!tree[@]}"; do
    pid=${tree[$i]}
    kill -0 "$pid" 2> /dev/null || continue
    seen=$(net_git_ident "$pid")
    [ -n "$seen" ] && [ "$seen" = "${idents[$i]}" ] && left+=("$pid")
  done
  # And whatever a root that is still the same process started since the TERM.
  for i in "${!roots[@]}"; do
    pid=${roots[$i]}
    kill -0 "$pid" 2> /dev/null || continue
    seen=$(net_git_ident "$pid")
    if [ -n "$seen" ] && [ "$seen" = "${root_idents[$i]}" ]; then left+=($(net_git_tree "$pid")); fi
  done
  [ "${#left[@]}" -eq 0 ] || kill -KILL "${left[@]}" 2> /dev/null || true
}

# A child started in the background ignores SIGINT, so Ctrl-C alone would leave a fetch or push running while the
# caller's cleanup ran. While one runs, INT, TERM and EXIT end it and its watchdog first; then the caller's own trap for
# that signal runs (merge-queue's `exit 130`), or, with none, the signal's default action. The caller's traps are put
# back afterwards. A trap is kept as one line of `trap -p`.
net_git_child=
net_git_dog=
net_git_saved_traps=
net_git_save_traps() {
  local file line
  file=$(mktemp "${TMPDIR:-/tmp}/podster-net-git-traps.XXXXXX") || return 1
  trap -p INT TERM EXIT > "$file"
  net_git_saved_traps=
  net_git_trap_INT= net_git_trap_TERM= net_git_trap_EXIT= net_git_has_INT=false net_git_has_TERM=false net_git_has_EXIT=false
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    net_git_saved_traps="$net_git_saved_traps$line
"
    eval "set -- $line"
    case "${4:-}" in
      INT | SIGINT) net_git_trap_INT=$3 net_git_has_INT=true ;;
      TERM | SIGTERM) net_git_trap_TERM=$3 net_git_has_TERM=true ;;
      EXIT | 0) net_git_trap_EXIT=$3 net_git_has_EXIT=true ;;
    esac
  done < "$file"
  rm -f "$file"
}
net_git_restore_traps() {
  trap - INT TERM EXIT
  eval "$net_git_saved_traps"
}
net_git_on() { # net_git_on INT|TERM|EXIT: the trap while a child runs
  local sig=$1 has cmd pid
  net_git_end "$net_git_child" "$net_git_dog"
  for pid in $net_git_child $net_git_dog; do wait "$pid" 2> /dev/null || true; done
  net_git_child= net_git_dog=
  net_git_restore_traps
  eval "has=\$net_git_has_$sig cmd=\$net_git_trap_$sig"
  if [ "$has" = true ]; then
    eval "$cmd"
  elif [ "$sig" != EXIT ]; then
    kill -s "$sig" $$
  fi
}

net_git_what() { # net_git_what CMD...: "git fetch" for `git -C x fetch -q origin`, or the command's first word
  local first=$1
  case "$first" in
    git | g)
      shift
      while [ "${1:-}" = -C ] || [ "${1:-}" = -c ]; do shift 2 || break; done
      echo "git ${1:-}" ;;
    *) echo "$first" ;;
  esac
}

# Never call net_git_once or net_git inside $(...), or any subshell, from a script that has a trap on EXIT. bash keeps
# the parent's traps visible to `trap -p` in a command substitution (checked on bash 3.2), so net_git_save_traps reads
# them there and net_git_restore_traps sets them in the subshell, whose EXIT then runs the caller's cleanup (removing a
# lock or a worktree the caller still uses) as the $(...) ends. merge-gate's gh_read does call it inside $(...), which
# is safe only because merge-gate sets no trap; scripts/test/merge-gate-selftest checks that.
net_git_once() { # net_git_once CMD...
  local marker code=0 timed_out
  [ "$net_git_ready" = true ] || net_git_init .
  marker=$(mktemp "${TMPDIR:-/tmp}/podster-net-git.XXXXXX") || return 1
  rm -f "$marker"
  net_git_save_traps || return 1
  trap 'net_git_on INT' INT
  trap 'net_git_on TERM' TERM
  trap 'net_git_on EXIT' EXIT
  (
    if [ -n "$net_git_ssh" ]; then export GIT_SSH_COMMAND="$net_git_ssh"; fi
    export GIT_HTTP_LOW_SPEED_LIMIT=${GIT_HTTP_LOW_SPEED_LIMIT:-1000} GIT_HTTP_LOW_SPEED_TIME=${GIT_HTTP_LOW_SPEED_TIME:-60}
    trap - INT TERM EXIT
    "$@"
  ) &
  net_git_child=$!
  # The watchdog: the real sleep, by path, so a stand-in `sleep` on PATH can't shorten it. Its output goes nowhere, so
  # a caller's $(...) never waits on it.
  (
    trap - INT TERM EXIT
    /bin/sleep "$net_git_deadline"
    : > "$marker"
    net_git_end "$net_git_child"
  ) > /dev/null 2>&1 < /dev/null &
  net_git_dog=$!
  wait "$net_git_child" 2> /dev/null || code=$?
  # Only the watchdog's own tree: its sleep, or its kill of a child that is already gone.
  kill -TERM $(net_git_tree "$net_git_dog") 2> /dev/null || true
  wait "$net_git_dog" 2> /dev/null || true
  net_git_child= net_git_dog=
  net_git_restore_traps
  timed_out=false
  if [ -e "$marker" ]; then timed_out=true; rm -f "$marker"; fi
  # A run that finished as the deadline came is kept as it ended.
  if [ "$timed_out" = true ] && [ "$code" -ne 0 ]; then
    net_git_problem="$(net_git_what "$@") timed out after $net_git_deadline s"
    return 124
  fi
  if [ "$code" -ne 0 ]; then net_git_problem="$(net_git_what "$@") failed (exit $code)"; fi
  return "$code"
}

net_git() { # net_git CMD...
  local code=0
  net_git_problem=
  net_git_once "$@" || code=$?
  if [ "$code" -eq 124 ]; then
    code=0
    net_git_once "$@" || code=$?
    if [ "$code" -eq 124 ]; then
      net_git_problem="$net_git_problem, twice"
    elif [ "$code" -ne 0 ]; then
      net_git_problem="$(net_git_what "$@") timed out after $net_git_deadline s, then its retry failed (exit $code)"
    fi
  fi
  return "$code"
}
