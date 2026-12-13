"""Project skills line up with the repo (hard zero).

A skill that does not line up fails quietly: a folder without ``SKILL.md`` or a ``name`` that differs from its folder
is never loaded, an empty description is never picked, and a script path or link left behind by a rename sends the
next agent to a file that is gone, so it writes the tool again. AGENTS.md pointing at ``.agents/skills/<name>`` and a
gate rule's ``SKILL = "<name>"`` must name a skill that is there.

Paths count from the repo root, from the skill's folder, or as shorthand from a module (``src/api/x.ts``); a path whose
first folder is not one of this repo's describes another system and is not checked. Placeholders (``<name>``, ``...``,
``Xxx``) and ``.kh/tmp/`` are skipped. The rule and ``scripts/dev/skill-tool.py check`` share one implementation.
"""

from __future__ import annotations

import importlib.util
import os

from .._base import ROOT

TITLE = "Skills line up with the repo"
SKILL = "kh-rule"
SCENE = "repo"
TOOL = os.path.join(ROOT, "scripts", "dev", "skill-tool.py")
FIX = ("fix the skill: make name match the folder, correct the path to where the file is now (git log --follow), "
       "or drop the line if the file is gone for good")


def _tool():
    spec = importlib.util.spec_from_file_location("kh_skill_tool", TOOL)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def check(save: bool) -> list[str]:
    del save
    if not os.path.isfile(TOOL):
        print("  scripts/dev/skill-tool.py is missing; skipped (reinstall the kit)")
        return []
    tool = _tool()
    found = tool.problems(ROOT)
    if not found:
        print(f"  All {len(tool.skill_files(ROOT))} project skills line up with the repo")
        return []
    return [f"{line} -- {FIX}" for line in found]
