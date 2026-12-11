"""Every reusable script belongs to a project skill (hard zero): some ``.agents/skills`` file names its path, or names
its folder with a wildcard (``scripts/plans/*.py``) for inputs a runner the skill names reads.

A script no skill names is a script no agent finds: the next agent writes it again. A project skill's description is
in every agent's context, so the skill that ships a tool is how the tool gets found; its body shows the command and
how to read the result. There is no baseline: on a kh upgrade the agent sorts every unowned script (kh-init,
CHANGES.md), and from then on a new script lands with its skill.

The rule and ``scripts/dev/skill-tool.py orphans`` share one implementation (that script), so both always agree.
Scanned: files with a script extension under ``rules.script_owner.dirs`` [``scripts``]. Skipped: the gate engine
(``scripts/check-lint.py``, ``scripts/lint/``), scripts the kit ships, files listed in ``.kh/kit.json``, tests and
excluded directories. One-off scripts belong in ``.kh/tmp/``, not here.
"""

from __future__ import annotations

import importlib.util
import os

from .._base import ROOT

TITLE = "Scripts belong to a skill"
SKILL = "kh-rule"
SCENE = "repo"
TOOL = os.path.join(ROOT, "scripts", "dev", "skill-tool.py")
FIX = ("attach it to the project skill for its kind of task: python scripts/dev/skill-tool.py add <skill> <script> "
       "--use \"<command>\" --when \"<when>\" (a kind with no skill: add --description to create a small one); "
       "a one-off: move it to .kh/tmp/")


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
    unowned = tool.orphans(ROOT)
    if not unowned:
        print(f"  All {len(tool.scripts(ROOT))} scripts are named by a project skill")
        return []
    return [f"{path}: no project skill names it -- {FIX}" for path in unowned]
