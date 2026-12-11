"""Rule package for check-lint: one rule per file under ``scripts/lint/rules/``, auto-discovered.

Each rule module exposes only:

* ``TITLE``: heading of its section in the output;
* ``SKILL``: the skill that teaches this rule (``kit_sync`` checks it exists);
* ``SCENE``: scene key (``scenes`` in ``lint.json``); decides its group in the catalog and which skill to read first when red;
* ``check(save: bool) -> list[str]``: returns failing problems (empty = pass) and prints its own status line;
  with ``save=True`` it tightens the baseline to the current counts;
* ratchet modules also have ``HINTS`` (key -> how to fix) and ``BASELINE`` (baseline file path).

Adding a rule = adding a file (``lintctl.py new``), never editing a registry: a registry is a shared file every
parallel line of work must edit, and it conflicts on every merge. To disable a rule, list it in ``disabled`` in ``lint.json``.
"""

from __future__ import annotations

import importlib
import pkgutil

from . import rules as _rules_pkg
from ._base import config


def _discover() -> tuple:
    disabled = set(config().get("disabled", []))
    modules = []
    for info in sorted(pkgutil.iter_modules(_rules_pkg.__path__), key=lambda item: item.name):
        if info.name.startswith("_") or info.name in disabled:
            continue
        modules.append(importlib.import_module(f"{_rules_pkg.__name__}.{info.name}"))
    return tuple(modules)


RULES = _discover()
