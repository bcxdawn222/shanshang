"""No real ``.env`` files in git (hard zero).

Local credentials for the test environment (database passwords, test accounts, API keys) live in ``.env`` at the
project root, which must be git-ignored; only ``.env.example`` (keys, no values) is committed. This goes red when a
real ``.env`` / ``.env.local`` / ``prod.env`` ... is tracked, so a credential cannot reach the remote by accident.
"""

from __future__ import annotations

import re

from .._base import git

TITLE = "No real .env files in git"
SKILL = "kh-start"
SCENE = "repo"
TEMPLATE = re.compile(r"(?i)\.(example|sample|template|dist)$")
ENV_FILE = re.compile(r"(?i)(^|/)(\.env(\.[\w-]+)?|[\w-]+\.env)$")


def check(save: bool) -> list[str]:
    del save
    output = git("ls-files", "-z")
    if output is None:
        print("  Not a git repository; skipped")
        return []
    found = [f"{name} is tracked by git and may hold credentials -- run git rm --cached {name}, add it to "
             ".gitignore, keep the keys (no values) in .env.example, and rotate anything that was pushed"
             for name in output.split("\0") if name and ENV_FILE.search(name) and not TEMPLATE.search(name)]
    if not found:
        print("  No .env files tracked")
    return found
