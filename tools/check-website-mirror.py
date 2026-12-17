"""Compare committed trees before pushing the two public branches, without fetching or writing."""

import argparse
import subprocess
from pathlib import Path


def tree(ref):
    result = subprocess.run(
        ["git", "ls-tree", "-rz", "--full-tree", "--end-of-options", ref],
        cwd=Path(__file__).resolve().parent.parent, check=True, stdout=subprocess.PIPE,
    )
    entries = {}
    for row in result.stdout.split(b"\0"):
        if row:
            metadata, name = row.split(b"\t", 1)
            entries[name.decode("utf-8", "surrogateescape")] = metadata
    return entries


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", help="commit containing web/")
    parser.add_argument("website", help="commit serving the site at its root")
    args = parser.parse_args()
    source = tree(args.source + ":web")
    website = tree(args.website)
    if "index.html" not in source or "README.md" not in source:
        parser.error("Expected web/index.html and web/README.md in the source")
    del source["README.md"]
    website.pop(".gitattributes", None)  # The website branch owns this file.
    missing = source.keys() - website.keys()
    extra = website.keys() - source.keys()
    changed = {p for p in source.keys() & website.keys() if source[p] != website[p]}
    for label, paths in [("missing", missing), ("unexpected", extra), ("different", changed)]:
        for path in sorted(paths):
            print(label, path)
    if extra or missing or changed:
        return 1
    print(f"OK: {len(source)} site files match, no README.md at the website root")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
