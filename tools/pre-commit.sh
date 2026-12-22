#!/bin/sh
# Stops a commit that changes a file under assets/aamio/ after it was published.
#
# www.aisense.no sends the files there with a year of cache, all but SOURCES.txt. A browser that has a file does not ask
# for it again, so new content under the same name never arrives. New content goes in a new folder named by version.
#
# Git copies no hooks with a clone. Install this one once in each clone, and again when it changes. It then covers every
# worktree of that clone, also those of the website branch. The line works in bash and in PowerShell:
#   cp tools/pre-commit.sh "$(git rev-parse --git-path hooks)/pre-commit"
# Run it without a commit:
#   git hook run pre-commit
#
# It reads what is staged and the two branches on origin as last fetched, and changes nothing.
set -eu
cd "$(git rev-parse --show-toplevel)"
stop=0

# check <published branch> <folder>
check() {
  staged=$(git ls-files --stage -- "$2")
  [ -n "$staged" ] || return 0
  if ! git rev-parse --verify --quiet "$1^{commit}" >/dev/null; then
    echo "pre-commit: $1 is not here, so nothing can be compared with it. Run git fetch origin and commit again." >&2
    exit 1
  fi
  # The newest line for a path holds what was last published there, also when the file has been removed since.
  published=$(git log --first-parent -m --format= --raw --no-abbrev --no-renames "$1" -- "$2")
  changed=$(printf '%s\n' "$published" "$staged" | awk -F '\t' -v free="$2/SOURCES.txt" '
    NF < 2 || $2 == free { next }
    { split($1, f, " ") }
    /^:/ { if (!($2 in last)) last[$2] = (f[5] == "D") ? f[3] : f[4]; next }
    ($2 in last) && last[$2] != f[2] { print "  " $2 }')
  if [ -n "$changed" ]; then
    stop=1
    echo "pre-commit: published files cannot change in place, since browsers keep them for a year:" >&2
    echo "$changed" >&2
    echo "Put the new content in a new folder named by version, link the pages there and list it in SOURCES.txt." >&2
    echo "This takes a published file back: git restore --source=$1 --staged --worktree -- <file>" >&2
  fi
  loose=$(git ls-files -- "$2" | grep -Ev "^$2/(SOURCES[.]txt|[^/]+-[0-9]+([.][0-9]+)+[^/]*/.+)$" || true)
  if [ -n "$loose" ]; then
    stop=1
    echo "pre-commit: files outside a folder named by version, such as aamio-0.8.15, could never be updated:" >&2
    echo "$loose" | sed 's/^/  /' >&2
    echo "Browsers keep everything under $2 for a year. Move them into such a folder, or out of $2." >&2
  fi
}

check origin/main web/assets/aamio
check origin/website assets/aamio
exit "$stop"
