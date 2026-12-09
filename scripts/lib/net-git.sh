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

net_git_kill_tree() { # net_git_kill_tree SIGNAL PID: the process and everything under it
  local child
  for child in $(pgrep -P "$2" 2> /dev/null); do net_git_kill_tree "$1" "$child"; done
  kill "-$1" "$2" 2> /dev/null || true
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

net_git_once() { # net_git_once CMD...
  local marker pid dog code=0 timed_out
  [ "$net_git_ready" = true ] || net_git_init .
  marker=$(mktemp "${TMPDIR:-/tmp}/podster-net-git.XXXXXX") || return 1
  rm -f "$marker"
  (
    if [ -n "$net_git_ssh" ]; then export GIT_SSH_COMMAND="$net_git_ssh"; fi
    export GIT_HTTP_LOW_SPEED_LIMIT=${GIT_HTTP_LOW_SPEED_LIMIT:-1000} GIT_HTTP_LOW_SPEED_TIME=${GIT_HTTP_LOW_SPEED_TIME:-60}
    "$@"
  ) &
  pid=$!
  # The watchdog: the real sleep, by path, so a stand-in `sleep` on PATH can't shorten it. Its output goes nowhere, so
  # a caller's $(...) never waits on it.
  (
    /bin/sleep "$net_git_deadline"
    : > "$marker"
    net_git_kill_tree TERM "$pid"
    /bin/sleep 2
    net_git_kill_tree KILL "$pid"
  ) > /dev/null 2>&1 < /dev/null &
  dog=$!
  wait "$pid" 2> /dev/null || code=$?
  net_git_kill_tree TERM "$dog"
  wait "$dog" 2> /dev/null || true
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
