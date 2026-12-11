"""No merge conflict markers in tracked text files (hard zero).

With several parallel lines and frequent merges, ``git apply --3way`` or manual conflict resolution sometimes leaves
``<<<<<<<`` / ``>>>>>>>`` in registry-like files while the command still reports success. Compilers only catch code
files; nobody catches Markdown, SQL, YAML or JSON, so this scans them in seconds.
Only full markers at line start count (7 characters + space or end of line), so separator lines in prose are safe.
"""

from __future__ import annotations

import os
import re

from .._base import ROOT, git

TITLE = "Merge conflict markers"
SKILL = "kh-start"
SCENE = "repo"
OPENER = re.compile(rb"^<{7}( |\r?$)", re.M)
MARKER = re.compile(rb"^(<{7}|>{7})( |\r?$)|^={7}\r?$", re.M)
TEXT_SUFFIXES = (".md", ".sql", ".yml", ".yaml", ".json", ".xml", ".java", ".kt", ".ts", ".tsx", ".js", ".jsx",
                 ".mjs", ".vue", ".py", ".sh", ".ps1", ".css", ".scss", ".less", ".html", ".properties", ".txt",
                 ".toml", ".gradle", ".go", ".cs")


def check(save: bool) -> list[str]:
    del save
    output = git("ls-files", "-z")
    if output is None:
        print("  Not a git repository; skipped")
        return []
    files = [name for name in output.split("\0") if name.endswith(TEXT_SUFFIXES)]
    found = []
    for name in files:
        path = os.path.join(ROOT, name)
        if not os.path.isfile(path):
            continue
        with open(path, "rb") as handle:
            data = handle.read()
        if OPENER.search(data):  # ======= without <<<<<<< is most likely a Markdown heading underline
            lines = [data.count(b"\n", 0, m.start()) + 1 for m in MARKER.finditer(data)]
            found.append(f"{name}:{lines[0]} has merge conflict markers ({len(lines)} in total) -- "
                         "finish resolving, delete the markers, then commit")
    if not found:
        print(f"  No conflict markers in {len(files)} tracked text files")
    return found
