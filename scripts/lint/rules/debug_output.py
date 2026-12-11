"""Debug output in production code (ratchet): Java ``System.out/err.print*`` and ``printStackTrace()``;
frontend ``console.log/debug`` and ``debugger``. Existing hits are frozen and may only shrink; tests are ignored.

Debug output bypasses log levels and masking: in production it floods the logs or leaks internal data to the browser console.
"""

from __future__ import annotations

import re

from .._base import baseline_path, line_hits, ratchet, walk

TITLE = "Debug output"
SKILL = "kh-start"
SCENE = "repo"
BASELINE = baseline_path("debug-output.json")
HINTS = {
    "java_stdout": "Replace System.out and printStackTrace with the project's logging facade (e.g. SLF4J log.info / log.error(msg, e))",
    "js_console": "Delete debugging console.log / debugger; diagnostics you keep go through the project's logger or console.warn/error",
}
JAVA = re.compile(r"\bSystem\.(out|err)\.print|\.printStackTrace\(\s*\)")
JS = re.compile(r"\bconsole\.(log|debug)\s*\(|^\s*debugger\s*;?\s*$")
COMMENT = re.compile(r"^\s*(//|\*|/\*)")


def check(save: bool) -> list[str]:
    found: dict[str, dict[str, list[int]]] = {key: {} for key in HINTS}
    for key, exts, pattern in (("java_stdout", (".java", ".kt"), JAVA),
                               ("js_console", (".ts", ".tsx", ".js", ".jsx", ".vue", ".mjs"), JS)):
        for path, rel in walk(exts):
            with open(path, encoding="utf-8", errors="replace") as handle:
                hits = line_hits(handle.read(), pattern, COMMENT)
            if hits:
                found[key][rel] = hits
    return ratchet(found, BASELINE, HINTS, save, TITLE)
