"""Skill descriptions stay few and short (ratchet): the project skills' descriptions together, past a character limit,
are frozen and may only shrink; each further 300 characters counts as one new hit.

Every project skill's description sits in every agent's context, so the total grows with each new skill however
short each SKILL.md stays (``agent_docs`` caps those). Past the limit a new skill or a longer description must free
room first: merge overlapping skills, cut descriptions to the task and its trigger words, delete skills nothing reads
(kh-start ``playbooks/tidy-skills-and-cli.md``). Skills kh serves (``kh-*``) and files kh installed are skipped. The
limit lives in ``rules.skill_descriptions.limit`` in ``lint.json`` (characters).
"""

from __future__ import annotations

import importlib.util
import os

from .._base import ROOT, baseline_path, config, kit_files, ratchet, rel, rule_config

TITLE = "Skill descriptions stay few and short"
SKILL = "kh-rule"
SCENE = "repo"
BASELINE = baseline_path("skill-descriptions.json")
TOOL = os.path.join(ROOT, "scripts", "dev", "skill-tool.py")
HINTS = {
    "descriptions": "every project skill's description is in every agent's context; free room before adding: merge "
                    "overlapping skills, cut descriptions to the task and its trigger words, delete skills nothing "
                    "reads (kh-start playbooks/tidy-skills-and-cli.md); each extra 300 characters counts as one hit",
}
DEFAULT_LIMIT = 6000
STEP = 300


def _tool():
    spec = importlib.util.spec_from_file_location("kh_skill_tool", TOOL)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def total() -> int:
    """Characters of every project skill's description, kh's own skills and kit-installed files left out."""
    folder = os.path.join(ROOT, config()["skills_dir"])
    count = 0
    for name, skill in _tool().skill_files(ROOT).items():
        if name.startswith("kh-") or rel(os.path.join(folder, name, "SKILL.md")) in kit_files():
            continue
        count += len(skill["description"])
    return count


def check(save: bool) -> list[str]:
    if not os.path.isfile(TOOL):
        print("  scripts/dev/skill-tool.py is missing; skipped (reinstall the kit)")
        return []
    limit = int(rule_config("skill_descriptions").get("limit", DEFAULT_LIMIT))
    count = total()
    found: dict[str, dict[str, list[int]]] = {"descriptions": {}}
    if count > limit:
        found["descriptions"][config()["skills_dir"]] = list(range(limit + 1, count + 1, STEP))
    print(f"  Project skill descriptions: {count}/{limit} characters")
    return ratchet(found, BASELINE, HINTS, save, TITLE)
