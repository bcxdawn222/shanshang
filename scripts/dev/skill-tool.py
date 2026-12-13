#!/usr/bin/env python
"""Tools live in the project skill that finds them. Find a tool, list scripts no skill names, attach a script to a skill.

A project skill's description is in every agent's context, so the skill that names a tool is how the next agent finds
it; a script no skill names gets written again. Standard library only; reads and writes only this repo.

  python scripts/dev/skill-tool.py find <word ...>          project skills whose description or tools match, with commands
  python scripts/dev/skill-tool.py orphans [--json]         scripts under scripts/ that no project skill names, by folder
  python scripts/dev/skill-tool.py check [--json]           skills that do not line up with the repo: name differs from
                                                            the folder, empty description, missing SKILL.md, a script
                                                            path or link that points nowhere, AGENTS.md or a gate rule
                                                            naming a skill that is not there
  python scripts/dev/skill-tool.py add <skill> <script> --use "<command>" --when "<when to run it>"
                                   [--reads "<how to read the result>"] [--description "<new skill's description>"]
                                                            list the script under the skill's "## Tools" (a new skill
                                                            needs --description: the task in users' words and when
                                                            to reach for it); then regenerates .claude/skills entries

A script counts as named when a skill file contains its repo path, or its folder with a wildcard (``scripts/plans/*.py``).
Exit codes: find 1 when nothing matches; orphans and check 1 when they find something; add 2 on bad input.
"""

from __future__ import annotations

import argparse
import fnmatch
import glob
import json
import os
import re
import subprocess
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
EXTS = (".py", ".sh", ".ps1", ".mjs", ".js", ".ts", ".cmd", ".bat")
ENGINE = ("scripts/check-lint.py", "scripts/lint/")
# Shipped by the kit and named by kh's own skills.
KIT_SCRIPTS = frozenset({"scripts/dev/claude-skills.py", "scripts/dev/decision-log.py", "scripts/dev/session-mine.py",
                         "scripts/dev/skill-ab.py", "scripts/dev/skill-tool.py", "scripts/dev/verify.py",
                         "scripts/dev/watch-pr.py", "scripts/dev/worktree-prune.py"})
EXCLUDE_DIRS = {"node_modules", "target", "build", "dist", "out", "coverage", "vendor", "__pycache__", ".git"}
TEST_MARKERS = ("/src/test/", "/test/", "/tests/", "/__tests__/", ".spec.", ".test.")
FRONT = re.compile(r"\A---\s*\n(.*?)\n---\s*\n", re.S)
NAME = re.compile(r"^[a-z0-9][a-z0-9-]*$")
CODE = re.compile(r"`([^`\n]+)`")
SCRIPT_PATH = re.compile(r"(?<![\w./*-])(\.?[\w.-]+(?:/[\w.*-]+)+\.(?:py|sh|ps1|mjs|js|ts|cmd|bat))(?![\w/-])")
LINK = re.compile(r"\]\(([^)\s]+)\)")
SKILL_REF = re.compile(r"\.agents/skills/([a-z0-9][a-z0-9-]*[a-z0-9])(?![\w*<{-])")
RULE_SKILL = re.compile(r"^SKILL\s*=\s*[\"']([^\"']*)[\"']", re.M)

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")


def _lint_config(root: str) -> dict:
    path = os.path.join(root, "scripts", "lint", "lint.json")
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    return {}


def skills_dir(root: str | None = None) -> str:
    root = root or ROOT
    return os.path.join(root, _lint_config(root).get("skills_dir", ".agents/skills"))


def _frontmatter(text: str) -> dict[str, str]:
    head = FRONT.match(text)
    fields: dict[str, str] = {}
    if head:
        for key in ("name", "description"):
            match = re.search(rf"^{key}:\s*(.*(?:\n[ \t]+.*)*)", head.group(1), re.M)
            fields[key] = " ".join(match.group(1).split()).strip("'\"") if match else ""
    return fields


def skill_files(root: str | None = None) -> dict[str, dict[str, str]]:
    """skill name -> {"description", "text"} (text: every Markdown file of the skill, separators normalized)."""
    root = root or ROOT
    found: dict[str, dict[str, str]] = {}
    folder = skills_dir(root)
    if not os.path.isdir(folder):
        return found
    for name in sorted(os.listdir(folder)):
        base = os.path.join(folder, name)
        main = os.path.join(base, "SKILL.md")
        if not os.path.isfile(main):
            continue
        chunks = []
        for here, _dirs, files in os.walk(base):
            for file in sorted(files):
                if file.endswith(".md"):
                    with open(os.path.join(here, file), encoding="utf-8", errors="replace") as handle:
                        chunks.append(handle.read().replace("\\", "/"))
        with open(main, encoding="utf-8", errors="replace") as handle:
            description = _frontmatter(handle.read()).get("description", "")
        found[name] = {"description": description, "text": "\n".join(chunks)}
    return found


def kit_files(root: str) -> set[str]:
    path = os.path.join(root, ".kh", "kit.json")
    if not os.path.isfile(path):
        return set()
    with open(path, encoding="utf-8") as handle:
        return set(json.load(handle).get("files", {}))


def scripts(root: str | None = None) -> list[str]:
    """Reusable scripts to account for: script extensions under the configured folders, minus engine, kit and tests."""
    root = root or ROOT
    config = _lint_config(root)
    excluded = EXCLUDE_DIRS | set(config.get("exclude_dirs", []))
    markers = tuple(config.get("test_markers", TEST_MARKERS))
    skip = kit_files(root) | KIT_SCRIPTS
    found = []
    for top in config.get("rules", {}).get("script_owner", {}).get("dirs", ["scripts"]):
        for base, dirs, names in os.walk(os.path.join(root, top)):
            dirs[:] = sorted(d for d in dirs if d not in excluded and not d.startswith("."))
            for name in sorted(names):
                path = os.path.relpath(os.path.join(base, name), root).replace(os.sep, "/")
                if (name.endswith(EXTS) and name != "__init__.py" and path not in skip
                        and not path.startswith(ENGINE) and not any(m in "/" + path for m in markers)):
                    found.append(path)
    return found


def owned(path: str, text: str) -> bool:
    """Named by path, or its folder is named with a wildcard."""
    return path in text or path.rsplit("/", 1)[0] + "/*" in text


def orphans(root: str | None = None) -> list[str]:
    found = scripts(root)
    if not found:
        return []
    text = "\n".join(skill["text"] for skill in skill_files(root).values())
    return [path for path in found if not owned(path, text)]


class _Repo:
    """The repo's files, to tell a stale path from shorthand. Skills write paths from the repo root, from the skill's
    folder, or from a module (``src/api/x.ts`` for ``frontend/src/api/x.ts``): any of those counts. A path counts as
    stale only when it claims this repo (its first folder is a top-level or module folder here) and no file matches
    it; other paths describe another system and are not checked."""

    def __init__(self, root: str):
        self.root = root
        try:
            out = subprocess.run(["git", "ls-files", "-co", "--exclude-standard"], cwd=root, capture_output=True,
                                 text=True, encoding="utf-8", check=True).stdout
            self.files = [line for line in out.splitlines() if line]
        except (OSError, subprocess.CalledProcessError):
            self.files = []
            for base, dirs, names in os.walk(root):
                dirs[:] = [d for d in dirs if d not in EXCLUDE_DIRS and not d.startswith(".")]
                self.files += [os.path.relpath(os.path.join(base, n), root).replace(os.sep, "/") for n in names]
        # Folders a path may start from: the repo's top level and one level down (frontend/src -> src).
        self.dirs = {part for path in self.files for part in path.split("/")[:-1][:2]}

    def resolves(self, path: str, here: str) -> bool:
        for base in (self.root, here):
            full = os.path.join(base, path)
            if ("*" in path and glob.glob(full)) or os.path.exists(full):
                return True
        tail = "/" + path.lstrip("./")
        if "*" in path:
            return any(fnmatch.fnmatch("/" + f, "*" + tail) for f in self.files)
        return any(("/" + f).endswith(tail) for f in self.files)

    def stale(self, path: str, here: str) -> bool:
        first = path.lstrip("./").split("/", 1)[0]
        return (first in self.dirs or os.path.isdir(os.path.join(here, first))) and not self.resolves(path, here)


def _placeholder(path: str) -> bool:
    return (any(c in path for c in "<>{}$") or "..." in path or "…" in path or re.search(r"xxx", path, re.I) is not None
            or path.startswith((".kh/tmp/", "~", "/", "http")) or "://" in path)


def _refs(text: str, repo: _Repo, here: str, skills: set[str]) -> list[str]:
    """Problems with what one Markdown file points at: script paths in code spans, relative links, skill folders."""
    found = []
    for span in CODE.findall(text):
        for path in SCRIPT_PATH.findall(span):
            if not _placeholder(path) and repo.stale(path, here):
                found.append(f"names {path}, which does not exist")
    for link in LINK.findall(text):
        target = link.split("#", 1)[0]
        if target and not _placeholder(target) and ":" not in target and not repo.resolves(target, here):
            found.append(f"links to {target}, which does not exist")
    for name in SKILL_REF.findall(text):
        if name not in skills and not name.startswith("kh-"):
            found.append(f"points at skill {name}, which has no folder")
    return found


def problems(root: str | None = None) -> list[str]:
    """Skills that do not line up with the repo: frontmatter that does not match the folder, paths and links that point
    nowhere, gate rules and AGENTS.md naming a skill that is not there. One line per problem, path first."""
    root = root or ROOT
    folder = skills_dir(root)
    shipped = kit_files(root)
    rel = lambda path: os.path.relpath(path, root).replace(os.sep, "/")
    names = set(os.listdir(folder)) if os.path.isdir(folder) else set()
    names = {n for n in names if os.path.isdir(os.path.join(folder, n))}
    repo = _Repo(root)
    found = []
    for name in sorted(names):
        if name.startswith("kh-"):
            continue  # kit skills: served by kh and checked in the kit
        base = os.path.join(folder, name)
        main = os.path.join(base, "SKILL.md")
        if not os.path.isfile(main):
            found.append(f"{rel(base)}/: no SKILL.md (the file name is case-sensitive), so no agent loads this skill")
            continue
        for here, _dirs, files in os.walk(base):
            for file in sorted(files):
                path = os.path.join(here, file)
                if not file.endswith(".md") or rel(path) in shipped:
                    continue
                with open(path, encoding="utf-8", errors="replace") as handle:
                    text = handle.read()
                if path == main:
                    fields = _frontmatter(text)
                    if not fields:
                        found.append(f"{rel(path)}: no frontmatter (--- name/description ---), so no agent finds it")
                    else:
                        if fields.get("name") != name:
                            found.append(f"{rel(path)}: name '{fields.get('name')}' differs from its folder '{name}'")
                        if not fields.get("description"):
                            found.append(f"{rel(path)}: empty description, so no agent knows when to read it")
                found += [f"{rel(path)}: {problem}" for problem in _refs(text.replace("\\", "/"), repo, here, names)]
    agents = os.path.join(root, "AGENTS.md")
    if os.path.isfile(agents):
        with open(agents, encoding="utf-8", errors="replace") as handle:
            found += [f"AGENTS.md: {p}" for p in _refs(handle.read().replace("\\", "/"), repo, root, names)]
    for path in sorted(glob.glob(os.path.join(root, "scripts", "lint", "rules", "*.py"))):
        with open(path, encoding="utf-8", errors="replace") as handle:
            match = RULE_SKILL.search(handle.read())
        if match and match.group(1) and not match.group(1).startswith("kh-") and match.group(1) not in names:
            found.append(f"{rel(path)}: SKILL = '{match.group(1)}', which is not a project skill")
    return found


def cmd_find(args) -> int:
    words = [w.lower() for w in args.words]
    hits = []
    for name, skill in skill_files().items():
        haystack = (name + " " + skill["description"]).lower()
        tools = [line.strip() for line in skill["text"].splitlines()
                 if "`" in line and any(w in line.lower() for w in words)]
        score = sum(haystack.count(w) for w in words) * 3 + len(tools)
        if score:
            hits.append((score, name, skill["description"], tools[:6]))
    if not hits:
        print("No project skill matches. If you write a reusable tool, attach it: skill-tool.py add ...")
        return 1
    for _score, name, description, tools in sorted(hits, reverse=True)[:5]:
        print(f"{name}: {description[:200]}")
        for line in tools:
            print(f"    {line[:200]}")
    return 0


def cmd_orphans(args) -> int:
    found = orphans()
    if args.json:
        print(json.dumps({"orphans": found}, ensure_ascii=False, indent=2))
        return 1 if found else 0
    if not found:
        print("Every script under scripts/ is named by a project skill")
        return 0
    groups: dict[str, list[str]] = {}
    for path in found:
        groups.setdefault(path.rsplit("/", 1)[0], []).append(path.rsplit("/", 1)[1])
    print(f"{len(found)} scripts no project skill names. For each: attach it to the skill for its kind of task "
          "(skill-tool.py add), add a small skill for a kind with none, or move a one-off to .kh/tmp/.")
    for folder, names in sorted(groups.items()):
        print(f"  {folder}/ ({len(names)}): {', '.join(names)}")
    return 1


def cmd_check(args) -> int:
    found = problems()
    if args.json:
        print(json.dumps({"problems": found}, ensure_ascii=False, indent=2))
    elif not found:
        print(f"All {len(skill_files())} project skills line up with the repo")
    else:
        print(f"{len(found)} places where a skill does not line up with the repo. Fix the skill (rename the folder or "
              "the name, correct the path), or restore what it points at:")
        for line in found:
            print(f"  {line}")
    return 1 if found else 0


def cmd_add(args) -> int:
    script = args.script.replace("\\", "/").removeprefix("./")
    if not NAME.match(args.skill):
        print(f"skill name '{args.skill}' must be lowercase letters, digits and hyphens", file=sys.stderr)
        return 2
    if not os.path.isfile(os.path.join(ROOT, script)):
        print(f"{script} does not exist (give the repo-relative path)", file=sys.stderr)
        return 2
    if script not in args.use:
        print(f"--use must contain the script path {script}, so the skill names it", file=sys.stderr)
        return 2
    path = os.path.join(skills_dir(), args.skill, "SKILL.md")
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
    elif not args.description:
        print(f"{args.skill} is a new skill: pass --description (the task in users' words and when to reach for it)",
              file=sys.stderr)
        return 2
    else:
        title = args.skill.replace("-", " ").capitalize()
        text = f"---\nname: {args.skill}\ndescription: {args.description}\n---\n\n# {title}\n\n## Tools\n"
    entry = f"- `{args.use}`: {args.when.rstrip('.')}." + (f" {args.reads.rstrip('.')}." if args.reads else "")
    if args.use in text:
        print(f"{args.skill} already lists `{args.use}`")
        return 0
    if "\n## Tools\n" in text:
        head, _, tail = text.partition("\n## Tools\n")
        section, nxt, rest = tail.partition("\n## ")
        text = head + "\n## Tools\n" + section.rstrip("\n") + "\n" + entry + "\n" + (("\n## " + rest) if nxt else "")
    else:
        text = text.rstrip("\n") + "\n\n## Tools\n\n" + entry + "\n"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    print(f"{os.path.relpath(path, ROOT)}: listed `{args.use}`")
    lintctl = os.path.join(ROOT, "scripts", "lint", "lintctl.py")
    if os.path.isfile(lintctl):
        subprocess.run([sys.executable, lintctl, "claude-skills"], cwd=ROOT, check=False)
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("find"); p.add_argument("words", nargs="+"); p.set_defaults(fn=cmd_find)
    p = sub.add_parser("orphans"); p.add_argument("--json", action="store_true"); p.set_defaults(fn=cmd_orphans)
    p = sub.add_parser("check"); p.add_argument("--json", action="store_true"); p.set_defaults(fn=cmd_check)
    p = sub.add_parser("add"); p.add_argument("skill"); p.add_argument("script")
    p.add_argument("--use", required=True, help="the exact command, containing the script path")
    p.add_argument("--when", required=True, help="when to run it")
    p.add_argument("--reads", help="how to read the result")
    p.add_argument("--description", help="description for a new skill")
    p.set_defaults(fn=cmd_add)
    args = parser.parse_args(argv)
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
