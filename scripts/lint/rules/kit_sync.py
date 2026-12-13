"""Rules and checks stay in sync (hard zero): every rule's SKILL exists, every scene's skills exist, and the catalog
and Claude Code entries are current.

When a rule and the skill that teaches it drift apart, whoever hits red cannot find the fix; a stale catalog is a fake list.
These are generated files; nobody should have to remember to regenerate them.
"""

from __future__ import annotations

import os

from .._base import ROOT, config

TITLE = "Rules and checks in sync"
SKILL = "kh-rule"
SCENE = "repo"


def _skill_exists(name: str) -> bool:
    if name.startswith("kh-"):
        return True  # kh skills are served by the kh MCP server, not kept in the project
    return any(os.path.isfile(os.path.join(ROOT, config()[key], name, "SKILL.md"))
               for key in ("skills_dir", "claude_skills_dir"))


def check(save: bool) -> list[str]:
    del save
    from .. import RULES, lintctl  # deferred: lintctl cannot be imported while the rules package is initializing
    from .._scenes import SCENES

    problems = []
    for module in RULES:
        skill = getattr(module, "SKILL", "")
        name = module.__name__.rsplit(".", 1)[-1]
        if not skill or not _skill_exists(skill):
            problems.append(f"rules/{name}.py: SKILL '{skill}' does not exist -- point it at the skill that teaches "
                            "this rule, or write that skill first")
        if getattr(module, "SCENE", "") not in SCENES:
            problems.append(f"rules/{name}.py: SCENE '{getattr(module, 'SCENE', '')}' is not in scenes in lint.json")
    for key, (title, _side, skills) in SCENES.items():
        for skill in skills:
            if not _skill_exists(skill):
                problems.append(f"scene {key} ({title}) lists skill '{skill}', which does not exist -- "
                                "fix lint.json or add the skill")
    if lintctl.catalog_stale():
        problems.append(f"{config()['catalog_path']} is out of date -- run python scripts/lint/lintctl.py catalog")
    stale = lintctl.claude_skills_stale()
    if stale:
        problems.append("Claude Code entries missing or stale (" + ", ".join(stale[:5])
                        + ") -- run python scripts/lint/lintctl.py claude-skills")
    if not problems:
        print(f"  {len(RULES)} rules and {len(SCENES)} scenes in sync; catalog and entries are current")
    return problems
