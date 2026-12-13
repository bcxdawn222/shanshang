"""The verify skill's feature map keeps its shape (hard zero).

Agents read the map cold, mid-task, and follow the matching feature file as a recipe. A feature file that is not
listed in the index is never found; a listed file that is gone sends the agent nowhere; a file without its four
sections leaves out how to reach the feature, how to drive it, or what proves it. Only maps whose README has the
``## Feature entry contract`` heading are checked (the format in ``kh-verify/feature-map.md``); an older map is
left alone until ``kh-verify`` converts it.
"""

from __future__ import annotations

import os
import re

from .._base import ROOT, config

TITLE = "Verify feature map shape"
SKILL = "kh-verify"
SCENE = "repo"
MARKER = "## Feature entry contract"
SECTIONS = ("Sub-features", "How to get to it (user's view)", "Driving it", "Gotchas")
LINK = re.compile(r"\]\(\s*(?:\./)?([^)\s#]+\.md)\s*\)")


def _read(path: str) -> str:
    with open(path, encoding="utf-8", errors="replace") as handle:
        return handle.read()


def _feature_problems(rel: str, text: str) -> list[str]:
    lines = [line.rstrip() for line in text.splitlines()]
    first = next((line for line in lines if line.strip()), "")
    problems = []
    if not first.startswith("# "):
        problems.append(f"{rel}: must start with an H1 title (`# <feature>`) and one paragraph on what the user sees")
    heads = [line[3:].strip() for line in lines if line.startswith("## ")]
    shaped = (len(heads) == 4 and heads[0] == SECTIONS[0] and heads[1] == SECTIONS[1]
              and heads[2].startswith(SECTIONS[2]) and heads[3] == SECTIONS[3])
    if not shaped:
        problems.append(f"{rel}: H2 sections are {heads or 'missing'}; want exactly "
                        + ", ".join(f"'{s}'" for s in SECTIONS) + " in this order (kh-verify/feature-map.md)")
    else:
        start = next(i for i, line in enumerate(lines) if line.startswith("## Driving it"))
        body = lines[start + 1:lines.index("## Gotchas", start)]
        if not any(line.strip().startswith("Preconditions:") for line in body):
            problems.append(f"{rel}: '## Driving it' must start with a 'Preconditions:' line")
    return problems


def check(save: bool) -> list[str]:
    del save
    skills = os.path.join(ROOT, config()["skills_dir"])
    problems, maps = [], 0
    for skill in sorted(os.listdir(skills)) if os.path.isdir(skills) else []:
        folder = os.path.join(skills, skill, "features")
        index = os.path.join(folder, "README.md")
        if not os.path.isfile(index) or MARKER not in _read(index):
            continue
        maps += 1
        base = f"{config()['skills_dir']}/{skill}/features"
        listed = set(LINK.findall(_read(index)))
        files = {n for n in os.listdir(folder) if n.endswith(".md") and n != "README.md"}
        for name in sorted(listed - files):
            problems.append(f"{base}/README.md links {name}, which does not exist -- write it or drop the link")
        for name in sorted(files - listed):
            problems.append(f"{base}/{name} is not linked from README.md '## Features' -- add "
                            f"`- [<title>](./{name}) covers ...`, or delete the file")
        for name in sorted(files):
            problems += _feature_problems(f"{base}/{name}", _read(os.path.join(folder, name)))
    if not problems:
        print(f"  {maps} feature map(s) in shape" if maps else "  No feature map in the kh format yet")
    return problems
