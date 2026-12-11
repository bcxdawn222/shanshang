"""Agent docs stay short (ratchet): a project skill's ``SKILL.md`` and the root ``AGENTS.md`` / ``CLAUDE.md`` over
their line limit are frozen and may only shrink; each further 50 lines counts as one new hit.

Agents asked to write down a workflow or a convention tend to write one long Markdown file. Every line of it is read on
every load, and the part that matters gets lost. A skill keeps steps, commands and pointers in ``SKILL.md`` and moves
detail into ``references/``; ``AGENTS.md`` keeps project-wide constraints and pointers to skills. Skills kh serves
(``kh-*``) and files kh installed are skipped. Limits live in ``rules.agent_docs.limits`` in ``lint.json``
(``SKILL.md`` and the root file names -> lines).
"""

from __future__ import annotations

import os

from .._base import ROOT, baseline_path, config, kit_files, ratchet, rel, rule_config

TITLE = "Agent docs stay short"
SKILL = "kh-start"
SCENE = "repo"
BASELINE = baseline_path("agent-docs.json")
HINTS = {
    "oversized": "A skill keeps steps, commands and pointers in SKILL.md and moves detail into references/<topic>.md; "
                 "AGENTS.md keeps project-wide constraints and pointers to skills, and workflows move into project "
                 "skills (kh-start references/skill-design.md); each extra 50 lines counts as one hit",
}
DEFAULT_LIMITS = {"SKILL.md": 500, "AGENTS.md": 200, "CLAUDE.md": 200}
STEP = 50


def _docs(limits: dict[str, int]):
    """(absolute path, limit) for each project skill's SKILL.md and each root file with a limit."""
    for name, limit in limits.items():
        if name != "SKILL.md":
            yield os.path.join(ROOT, name), limit
    folder = os.path.join(ROOT, config()["skills_dir"])
    if "SKILL.md" in limits and os.path.isdir(folder):
        for skill in sorted(os.listdir(folder)):
            if not skill.startswith("kh-"):
                yield os.path.join(folder, skill, "SKILL.md"), limits["SKILL.md"]


def check(save: bool) -> list[str]:
    limits = rule_config("agent_docs").get("limits", DEFAULT_LIMITS)
    found: dict[str, dict[str, list[int]]] = {"oversized": {}}
    for path, limit in _docs(limits):
        if not os.path.isfile(path) or rel(path) in kit_files():
            continue
        with open(path, encoding="utf-8", errors="replace") as handle:
            count = sum(1 for _ in handle)
        if count > limit:
            found["oversized"][rel(path)] = list(range(limit + 1, count + 1, STEP))
    return ratchet(found, BASELINE, HINTS, save, TITLE)
