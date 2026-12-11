"""Generate the thin Claude Code entries .claude/skills/<name>/SKILL.md from .agents/skills (standalone).

    python scripts/dev/claude-skills.py            # write / refresh / remove generated entries
    python scripts/dev/claude-skills.py --check    # exit 1 if any entry is missing or stale

Same output as ``scripts/lint/lintctl.py claude-skills``; this copy exists for projects that keep their own gate
engine (kh installs no ``scripts/lint`` there). Hand-written ``.claude/skills`` entries are never touched.
Standard library only.
"""

from __future__ import annotations

import argparse
import contextlib
import glob
import os
import re
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SKILLS_DIR = ".agents/skills"
CLAUDE_DIR = ".claude/skills"
GENERATED_MARK = "<!-- generated-by: kamioj-harness lintctl claude-skills; edit the .agents/skills copy instead -->"


def _read(path: str) -> str:
    if not os.path.isfile(path):
        return ""
    with open(path, encoding="utf-8") as handle:
        return handle.read().replace("\r\n", "\n")


def wanted(root: str) -> dict[str, str]:
    out = {}
    for path in sorted(glob.glob(os.path.join(root, SKILLS_DIR, "*", "SKILL.md"))):
        name = os.path.basename(os.path.dirname(path))
        front = re.match(r"---\n.*?\n---\n", _read(path), re.S)
        if front:
            out[name] = (front.group(0) + "\n" + GENERATED_MARK + "\n\n"
                         f"The body is at `{SKILLS_DIR}/{name}/SKILL.md` in the repo root (shared by Codex and Claude Code). "
                         "Read it first, then read other files in that directory as it tells you.\n")
    return out


def generated(root: str) -> dict[str, str]:
    return {os.path.basename(os.path.dirname(p)): p for p in glob.glob(os.path.join(root, CLAUDE_DIR, "*", "SKILL.md"))
            if GENERATED_MARK in _read(p)}


def stale(root: str) -> list[str]:
    want, have = wanted(root), generated(root)
    out = []
    for name, text in want.items():
        path = os.path.join(root, CLAUDE_DIR, name, "SKILL.md")
        if (name in have and _read(path) != text) or not os.path.isfile(path):
            out.append(name)
    return out + sorted(name for name in have if name not in want)


def write_entries(root: str) -> tuple[int, list[str]]:
    want, have = wanted(root), generated(root)
    for name, path in have.items():
        if name not in want:
            os.remove(path)
            with contextlib.suppress(OSError):
                os.rmdir(os.path.dirname(path))
    written, skipped = 0, []
    for name, text in want.items():
        path = os.path.join(root, CLAUDE_DIR, name, "SKILL.md")
        if os.path.isfile(path) and name not in have:
            skipped.append(name)  # hand-written entry with the same name: never overwrite
            continue
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        written += 1
    return written, skipped


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--root", default=ROOT, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    if args.check:
        names = stale(args.root)
        if names:
            print("Claude Code entries missing or stale: " + ", ".join(names) + "; run python scripts/dev/claude-skills.py")
            return 1
        print("Claude Code entries are current")
        return 0
    written, skipped = write_entries(args.root)
    print(f"Generated {written} Claude Code entries ({CLAUDE_DIR})")
    if skipped:
        print("Hand-written entries with the same name, left as they are: " + ", ".join(skipped))
    return 0


if __name__ == "__main__":
    sys.exit(main())
