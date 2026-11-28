# Sourced, not run: says which commit the content Worker was built from and what changed in its packages since, so a
# staging check never runs against a content Worker older than the code it needs. It only reports, and never refuses:
# scripts/deploy-staging and scripts/deploy-content without --deploy print it and carry on.
#
# The commit comes from the deployment itself. scripts/deploy-content deploys each Worker with wrangler's version
# message `scripts/deploy-content from main at <full sha>` and the tag `main-<12 hex>`, and its report reads the live
# version's message back from Cloudflare with the deploy token. scripts/deploy-staging has no token for the content
# Worker's account, so deploy-content keeps a copy of what it deployed or read in a local record, CONTENT_RECORD, and
# deploy-staging reads that. The record holds a commit and a version ID, nothing secret.
#
# Used by scripts/deploy-content and scripts/deploy-staging. It needs git, and the caller's working directory in the
# checkout.

# The local record: one line, `<40 hex or unknown> <version ID or unknown>`.
CONTENT_RECORD_NAME=.podster/content-worker-built-from
# What a deploy's version message says, and how it is read back.
CONTENT_MESSAGE_PREFIX="scripts/deploy-content from main at "
# The packages scripts/deploy-content builds the two Workers from. Their tests change nothing deployed.
CONTENT_PATHS=(apps/content apps/outbound ':(exclude)apps/content/test' ':(exclude)apps/outbound/test')
# At most this many commits are listed; the rest are counted.
CONTENT_LIST_MAX=20

# content_message SHA: the version message a deploy from SHA carries.
content_message() { printf '%s%s' "$CONTENT_MESSAGE_PREFIX" "$1"; }
# content_tag SHA: the version tag, short enough for Cloudflare's tag field.
content_tag() { printf 'main-%s' "${1:0:12}"; }
# content_sha_from_message MESSAGE: prints the full sha a deploy's message names, or fails when it names none.
content_sha_from_message() {
  local message=$1 sha
  case "$message" in "$CONTENT_MESSAGE_PREFIX"*) ;; *) return 1 ;; esac
  sha=${message#"$CONTENT_MESSAGE_PREFIX"}
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || return 1
  printf '%s' "$sha"
}

# content_record_read FILE: sets content_built and content_version from the record. Anything but a well-formed record
# reads as no record: content_built=unrecorded.
content_record_read() {
  local file=$1 line built version rest
  content_built=unrecorded content_version=unknown
  [ -f "$file" ] && [ ! -L "$file" ] || return 0
  [ "$(wc -l < "$file" | tr -d ' ')" -le 1 ] || return 0
  line=$(head -c 200 "$file")
  read -r built version rest <<< "$line" || true
  [ -z "${rest:-}" ] || return 0
  [[ "${built:-}" =~ ^([0-9a-f]{40}|unknown)$ ]] || return 0
  [[ "${version:-}" =~ ^([0-9a-f-]{36}|unknown)$ ]] || return 0
  content_built=$built content_version=$version
}

# content_record_write FILE BUILT VERSION: writes the record, in a folder of mode 0700 if it has to make one. A failure
# is said, and never stops the caller.
content_record_write() {
  local file=$1 dir
  dir=$(dirname "$file")
  if { [ -d "$dir" ] || mkdir -m 700 "$dir" 2> /dev/null; } \
    && printf '%s %s\n' "$2" "$3" > "$file.next" 2> /dev/null && chmod 600 "$file.next" && mv -f "$file.next" "$file"; then
    echo "recorded in ~/$CONTENT_RECORD_NAME for scripts/deploy-staging: built from $2, version $3"
  else
    rm -f "$file.next" 2> /dev/null || true
    echo "WARN    couldn't write ~/$CONTENT_RECORD_NAME, so scripts/deploy-staging can't say which commit the content Worker was built from"
  fi
}

# content_drift BUILT VERSION TARGET SOURCE COMMAND: prints the report. BUILT is a full sha, `unknown` (the live version
# names no commit), `none` (no content Worker yet), `unrecorded` (no local record) or `unread` (Cloudflare couldn't be
# read). TARGET is the commit to deploy, origin/main's tip. SOURCE says where BUILT came from. COMMAND is the owner's
# exact command. Callers run it as `content_drift ... || true`: nothing in it may stop them. Sets content_behind to true when the owner has a deploy to make, or can't tell whether they have.
content_drift() {
  local built=$1 version=$2 target=$3 source=$4 command=$5 commits count dirs last
  content_behind=true
  last=$(git log -1 --format='%h %s' "$target" -- "${CONTENT_PATHS[@]}" 2> /dev/null || true)
  case "$built" in
    none)
      echo "WARN    there is no content Worker on the account yet."
      ;;
    unknown)
      echo "WARN    the content Worker's live version (${version}) records no source commit ($source): it was deployed before"
      echo "        scripts/deploy-content recorded one, or some other way. Its packages last changed at ${last:-an unknown commit}."
      ;;
    unrecorded)
      echo "WARN    which commit the content Worker was built from isn't recorded on this machine (~/$CONTENT_RECORD_NAME)."
      echo "        scripts/deploy-content writes it at each deploy, and its report without --deploy reads it from Cloudflare."
      echo "        Its packages last changed at ${last:-an unknown commit}."
      ;;
    unread)
      echo "WARN    which commit the content Worker was built from couldn't be read ($source)."
      ;;
    *)
      if ! git cat-file -e "$built^{commit}" 2> /dev/null; then
        echo "WARN    content Worker built from $built ($source), a commit this checkout doesn't have."
      elif ! git merge-base --is-ancestor "$built" "$target" 2> /dev/null; then
        echo "WARN    content Worker built from $built ($source), which isn't in the history of $target."
      else
        # Whether anything deployed differs is the tree's question; the commits only say why. Merge commits are left
        # out of the list, since the commits they bring are in it.
        dirs=$(git diff --name-only "$built" "$target" -- "${CONTENT_PATHS[@]}" 2> /dev/null | cut -d/ -f1-2 | sort -u | paste -s -d ' ' - | sed 's/ / and /g' || true)
        if [ -z "$dirs" ]; then
          content_behind=false
          echo "ok      content Worker built from $built ($source); apps/content and apps/outbound haven't changed since then."
          return 0
        fi
        commits=$(git log --no-merges --format='%h %s' "$built..$target" -- "${CONTENT_PATHS[@]}" 2> /dev/null || true)
        count=$(grep -c . <<< "$commits" || true)
        echo "WARN    content Worker built from $built ($source); $dirs changed since then in $count commit$([ "$count" -eq 1 ] || echo s):"
        if [ "$count" -gt 0 ]; then head -n "$CONTENT_LIST_MAX" <<< "$commits" | sed 's/^/          /'; fi
        if [ "$count" -gt "$CONTENT_LIST_MAX" ]; then echo "          and $((count - CONTENT_LIST_MAX)) more"; fi
      fi
      ;;
  esac
  echo "        Deploy $target, origin/main's tip, once ci.yml is green on it. The owner runs, at a terminal, in a clean"
  echo "        checkout detached there (git checkout --detach origin/main):"
  echo "          $command"
}
