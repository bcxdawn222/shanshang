"""A change repeated across many files names the tool that made it (hard zero, this branch only).

Agents keep hand-editing the same change file by file: slow, expensive in tokens, and easy to get one site wrong.
This rule looks at the non-merge commits between the merge base and HEAD. For every one-for-one line replacement it
cuts the part that actually changed (``Instant.now()`` -> ``clock.instant()``); a block that is only added or only
removed counts as a whole. When one such change shows up in ``min_files`` [8] or more files, at least one commit that
made it must carry a line in its message:

    mechanical-tool: <script path, recipe, or IDE refactor>

A repo path given there must be committed at HEAD; a script under ``.kh/tmp/`` does not count, because a throwaway
cannot be rerun on the next change of the same kind. Name a committed replacer (its project skill shows the command),
or an IDE refactor (``mechanical-tool: IDEA rename FooService -> BarService``). A hand edit does not count: redo it with a tool
(kh-start ``playbooks/mechanical-change.md``: a checker that counts what is left, a replacer that changes it), then
add the line.

Each commit that made such a change is reported once. Files under ``exclude_dirs``, lock files and tool-written files
(frozen stores, baselines) are not counted, nor is a lone import line (the rename behind it is).

Parameters under ``rules.mechanical_tool`` in ``lint.json``: ``min_files``, ``since`` (ISO date; older commits are
skipped, set it when adopting the rule on a long-lived branch), ``exclude_suffixes``, ``exclude_parts``.
"""

from __future__ import annotations

import os
import re
from collections import defaultdict

from .._base import ROOT, config, git, merge_base, rule_config

TITLE = "Mechanical changes name their tool"
SKILL = "kh-start"
SCENE = "repo"
TRAILER = "mechanical-tool:"
DEFAULT_MIN_FILES = 8
RUNNERS = {"python", "python3", "py", "node", "bash", "sh", "pwsh", "powershell"}
APPLY_FLAGS = {"--apply", "--fix", "--write", "--in-place", "-i"}
DEFAULT_EXCLUDE = (".json", ".lock", ".snap", ".svg", ".min.js", ".map", "package-lock.json", "pnpm-lock.yaml",
                   "yarn.lock", ".csv")
DEFAULT_EXCLUDE_PARTS = ("archunit-store", "baseline")  # written by tools, not by hand
IMPORT = re.compile(r"^(import|from \S+ import|using|#include|require\(|const \w+ = require\()")
WORD = re.compile(r"\w")
SPACES = re.compile(r"\s+")


def _widen(text: str, start: int, end: int) -> tuple[int, int]:
    """Grow [start, end) to whole identifiers so a rename reads FooService->BarService, not Foo->Bar."""
    while start > 0 and WORD.match(text[start - 1]) and (start == len(text) or WORD.match(text[start])):
        start -= 1
    while end < len(text) and WORD.match(text[end]) and end > 0 and WORD.match(text[end - 1]):
        end += 1
    return start, end


def change_of(old: str, new: str) -> tuple[str, str] | None:
    """The part of a line that changed, trimmed of the common prefix and suffix and widened to whole words."""
    old, new = old.strip(), new.strip()
    if SPACES.sub("", old) == SPACES.sub("", new):
        return None  # formatting only
    prefix = 0
    while prefix < min(len(old), len(new)) and old[prefix] == new[prefix]:
        prefix += 1
    suffix = 0
    while suffix < min(len(old), len(new)) - prefix and old[-1 - suffix] == new[-1 - suffix]:
        suffix += 1
    old_start, old_end = _widen(old, prefix, len(old) - suffix)
    new_start, new_end = _widen(new, prefix, len(new) - suffix)
    return old[old_start:old_end], new[new_start:new_end]


def hunk_changes(removed: list[str], added: list[str]) -> list[str]:
    """Change signatures of one -U0 hunk."""
    if removed and added and len(removed) == len(added):
        result = []
        for old, new in zip(removed, added):
            pair = change_of(old, new)
            if pair and len(pair[0]) + len(pair[1]) >= 3:
                result.append(f"{pair[0]!r} -> {pair[1]!r}")
        return result
    lines = [SPACES.sub(" ", line.strip()) for line in (added or removed) if line.strip()]
    block = "\n".join(lines)
    if not block or len(block) < 3 or (removed and added):
        return []  # uneven replacements are real edits, not one change repeated
    if len(lines) == 1 and IMPORT.match(block):
        return []  # one import line follows whatever else changed; the rename that caused it is counted itself
    return [("+ " if added else "- ") + repr(block)]


def skipped(path: str, suffixes: tuple[str, ...], parts: tuple[str, ...], dirs: set[str]) -> bool:
    """Generated or tool-written files: lock files, baselines, frozen stores, excluded directories."""
    if path.endswith(suffixes) or any(part in path for part in parts):
        return True
    return any(segment in dirs for segment in path.split("/")[:-1])


def parse_log(text: str, excluded) -> list[tuple[str, str, str]]:
    """(commit, path, signature) for every change in ``git log -p -U0 --format=%x00%H``."""
    found = []
    commit = path = ""
    removed: list[str] = []
    added: list[str] = []

    def flush():
        if commit and path and (removed or added):
            for signature in hunk_changes(removed, added):
                found.append((commit, path, signature))
        removed.clear()
        added.clear()

    for line in text.splitlines():
        if line.startswith("\0"):
            flush()
            commit, path = line[1:].strip(), ""
        elif line.startswith("diff --git "):
            flush()
            path = ""
        elif line.startswith("+++ "):
            target = line[4:].strip()
            path = "" if target == "/dev/null" else target.removeprefix("b/")
            if path and excluded(path):
                path = ""
        elif line.startswith("@@"):
            flush()
        elif line.startswith("--- "):
            continue
        elif path and line.startswith("-"):
            removed.append(line[1:])
        elif path and line.startswith("+"):
            added.append(line[1:])
    flush()
    return found


def tool_lines(rev_range: str, root: str) -> dict[str, str]:
    """commit -> the tool its message names, for commits that carry a ``mechanical-tool:`` line."""
    named = {}
    for record in (git("log", "--no-merges", "--format=%x00%H%n%B", rev_range, root=root) or "").split("\0"):
        head, _, body = record.partition("\n")
        for line in body.splitlines():
            if line.strip().lower().startswith(TRAILER):
                named[head.strip()] = line.strip()[len(TRAILER):].strip()
    return named


def _script_token(tool: str) -> tuple[str, list[str]]:
    """Return (script path or first token, all tokens) after skipping an optional interpreter runner."""
    tokens = [part.strip("`'\"") for part in tool.split() if part.strip("`'\"")]
    if not tokens:
        return "", []
    if os.path.basename(tokens[0]).lower().removesuffix(".exe") in RUNNERS and len(tokens) > 1:
        for candidate in tokens[1:]:
            if not candidate.startswith("-"):
                return candidate, tokens
    return tokens[0], tokens


def tool_problem(tool: str, root: str) -> str:
    """Why the named tool does not count, or '' when it does. A repo path must be committed at HEAD; a scratch
    script is a throwaway nobody can rerun on the next change of the same kind, and a read-only checker is not a
    replacer."""
    first, tokens = _script_token(tool)
    norm = first.replace("\\", "/")
    if norm.startswith(".kh/tmp/") or "/.kh/tmp/" in norm:
        return (f"names the scratch script {first} -- make it a reusable script (parameters, dry run, safe to "
                "rerun) in the project skill for this kind of change, with a check that counts what is left; commit "
                "both and name that")
    if "/" not in norm or norm.startswith(("http:", "https:")):
        return ""
    base = norm.rsplit("/", 1)[-1].lower()
    is_lint = norm == "scripts/check-lint.py" or norm.startswith("scripts/lint/") or "/scripts/lint/" in norm
    is_checker = base.startswith(("check-", "check_")) and not any(tok in APPLY_FLAGS for tok in tokens)
    if is_lint or is_checker:
        return (f"names a checker ({first}), not a replacer or scaffolder -- a checker counts violations while a "
                "replacer/scaffolder makes the edits (kh-start playbooks/mechanical-change.md); commit the replacer "
                "and name that")
    if git("cat-file", "-e", f"HEAD:{norm}", root=root) is None:
        return f"names {first}, which is not committed at HEAD -- commit the tool and name it in its project skill"
    return ""


def scan(rev_range: str, root: str = ROOT, settings: dict | None = None) -> list[str]:
    settings = rule_config("mechanical_tool") if settings is None else settings
    min_files = int(settings.get("min_files", DEFAULT_MIN_FILES))
    suffixes = tuple(settings.get("exclude_suffixes", DEFAULT_EXCLUDE))
    parts = tuple(settings.get("exclude_parts", DEFAULT_EXCLUDE_PARTS))
    dirs = set(config()["exclude_dirs"])
    args = ["log", "--no-merges", "-p", "-U0", "-M", "--no-color", "--no-ext-diff", "--format=%x00%H"]
    if settings.get("since"):
        args.append(f"--since={settings['since']}")
    text = git(*args, rev_range, root=root) or ""
    files: dict[str, set[str]] = defaultdict(set)
    by_commit: dict[tuple[str, str], set[str]] = defaultdict(set)
    for commit, path, signature in parse_log(text, lambda p: skipped(p, suffixes, parts, dirs)):
        files[signature].add(path)
        by_commit[(signature, commit)].add(path)
    named = tool_lines(rev_range, root)
    # One problem per commit: adding the line to that commit (or redoing it with a tool) is the fix.
    flagged: dict[str, list[tuple[int, str]]] = defaultdict(list)
    for (signature, commit), paths in by_commit.items():
        if len(files[signature]) >= min_files and len(paths) >= 2:
            flagged[commit].append((len(paths), signature))
    problems = []
    for commit, hits in flagged.items():
        hits.sort(reverse=True)
        count, signature = hits[0]
        shown = signature if len(signature) <= 120 else signature[:117] + "..."
        more = f" and {len(hits) - 1} more repeated changes" if len(hits) > 1 else ""
        subject = (git("log", "-1", "--format=%s", commit, root=root) or "").strip()[:70]
        tool = named.get(commit)
        if tool is not None:
            reason = tool_problem(tool, root) if tool else "names no tool"
            if reason:
                problems.append(f"{commit[:9]} {subject}: '{TRAILER}' {reason}")
        else:
            problems.append(f"{commit[:9]} {subject}: {shown} in {count} files{more}, no '{TRAILER} <script|"
                            "recipe|IDE refactor>' line -- if edited by hand, redo it with a tool (kh-start "
                            "playbooks/mechanical-change.md), then name the tool in the commit message")
    return sorted(problems)


def check(save: bool) -> list[str]:
    del save
    base = merge_base()
    if not base:
        print("  No merge base with the main branch; skipped")
        return []
    problems = scan(f"{base}..HEAD")
    if not problems:
        print("  No change repeated across many files without a named tool on this branch")
    return problems
