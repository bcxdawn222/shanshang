"""File length limit (ratchet): files over the limit are frozen and may only shrink; each further 100 lines in an
oversized file counts as one new hit.

Large files are where agents love to append: they only see the open file and copy the nearest example, so it keeps growing.
Limits live in ``rules.file_size.limits`` in ``lint.json`` (extension -> lines).
"""

from __future__ import annotations

import os

from .._base import baseline_path, ratchet, rule_config, walk

TITLE = "File length limit"
SKILL = "kh-architect"
SCENE = "repo"
BASELINE = baseline_path("file-size.json")
HINTS = {
    "oversized": "Split by responsibility (one owner per piece of state, one way to do each thing) before adding features; "
                 "each extra 100 lines in an oversized file counts as one hit",
}
DEFAULT_LIMITS = {".java": 800, ".kt": 800, ".go": 800, ".py": 800, ".cs": 800,
                  ".ts": 600, ".tsx": 600, ".js": 600, ".jsx": 600, ".vue": 600}
STEP = 100


def check(save: bool) -> list[str]:
    limits = rule_config("file_size").get("limits", DEFAULT_LIMITS)
    found: dict[str, dict[str, list[int]]] = {"oversized": {}}
    for path, rel in walk(limits):
        with open(path, encoding="utf-8", errors="replace") as handle:
            count = sum(1 for _ in handle)
        limit = limits[os.path.splitext(path)[1]]
        if count > limit:
            found["oversized"][rel] = list(range(limit + 1, count + 1, STEP))
    return ratchet(found, BASELINE, HINTS, save, TITLE)
