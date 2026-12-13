"""Classification of checks: scenes (routing to skills), sides and stages, all read from ``lint.json``.

Every check is classified on three axes:

* **scene**: what kind of work runs into it; each scene maps to the skill to read first. The list is closed:
  a new scene must come with a skill;
* **side**: set by the scene (backend, frontend, repo);
* **stage**: where it runs (locally while writing, before push, CI branch check, ...).

check-lint modules declare their scene with a ``SCENE`` constant. Other entry points that are not check-lint modules
(formatter, compiler, ESLint, architecture tests, ...) are registered under ``gates`` in ``lint.json``:
``{"name", "scene", "what", "stages": [...]}``. ``lintctl.py catalog`` builds the catalog from this, and
``kit_sync`` checks the catalog is current.
"""

from __future__ import annotations

from ._base import config

# scene key -> (title, side, skills to read first)
SCENES: dict[str, tuple[str, str, tuple[str, ...]]] = {
    key: (value.get("title", key), value.get("side", "Repo"), tuple(value.get("skills", ())))
    for key, value in config()["scenes"].items()
}

# stage key -> (title, how to run, blocking or not)
STAGES: dict[str, tuple[str, str, str]] = {
    key: (value.get("title", key), value.get("how", ""), value.get("block", ""))
    for key, value in config()["stages"].items()
}

# stages in which check-lint modules run
MODULE_STAGES: tuple[str, ...] = tuple(key for key in config()["module_stages"] if key in STAGES)

# other entry points: (name, scene, what it blocks, stages)
GATES: tuple[tuple[str, str, str, tuple[str, ...]], ...] = tuple(
    (gate["name"], gate.get("scene", ""), gate.get("what", ""), tuple(gate.get("stages", ())))
    for gate in config()["gates"]
)


def stage_names(keys) -> str:
    return ", ".join(STAGES[key][0].split("·")[-1].strip() for key in keys if key in STAGES)
