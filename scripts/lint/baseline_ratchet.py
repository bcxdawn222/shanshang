"""No baseline file may grow: compare the current baselines with those at the merge base; block new entries or larger counts.

Baselines are ``scripts/lint/baselines/*.json`` plus the JSON files listed in ``baseline_files`` in ``lint.json``.
The only legal growth is the first freeze of a new rule (the key does not exist at the merge base), and it needs
a line in some commit message on this branch:

    baseline-grow: <repo-relative path>:<key> <reason>

Files renamed with git on this branch: old paths at the merge base are mapped to new paths before comparing, so
keys rewritten by ``lintctl.py renames`` do not count as new. If there is no merge base (no main branch, empty repo),
the check is skipped with a message.
"""

from __future__ import annotations

import json
import os
import sys
from collections import Counter

try:
    from ._base import BASELINES, ROOT, base_ref, config, git, merge_base, rel, renames
except ImportError:  # run as a standalone file, without package context
    sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    from lint._base import BASELINES, ROOT, base_ref, config, git, merge_base, rel, renames


def counts(value: object, path: tuple[str, ...] = ()) -> Counter:
    if type(value) is int and value >= 0:
        return Counter({("count", *path): value})
    if isinstance(value, list):
        return Counter(("entry", *path, json.dumps(entry, ensure_ascii=False, sort_keys=True)) for entry in value)
    if isinstance(value, dict):
        result: Counter = Counter()
        for key, nested in value.items():
            if key != "note" or not isinstance(nested, str):
                result.update(counts(nested, path + (key,)))
        return result
    if isinstance(value, (str, float, bool)) or value is None:
        return Counter()
    raise ValueError(f"invalid baseline count {'/'.join(path)}: {type(value).__name__}")


def rules(text: str) -> dict[str, Counter]:
    baseline = json.loads(text)
    return {name: counts(value) for name, value in baseline.items() if name != "note" or not isinstance(value, str)}


def follow_renames(before: dict[str, Counter], moves: dict[str, str]) -> dict[str, Counter]:
    if not moves:
        return before
    result = {}
    for rule, counter in before.items():
        moved: Counter = Counter()
        for key, value in counter.items():
            moved[tuple(moves.get(part, part) for part in key)] += value
        result[rule] = moved
    return result


def approvals(base: str) -> dict[str, str]:
    approved = {}
    for line in (git("log", "--format=%B", f"{base}..HEAD") or "").splitlines():
        if line.startswith("baseline-grow:"):
            parts = line[len("baseline-grow:"):].strip().split(maxsplit=1)
            if len(parts) == 2 and parts[1].strip():
                approved[parts[0]] = parts[1].strip()
    return approved


def baseline_files() -> list[str]:
    files = [rel(os.path.join(BASELINES, name)) for name in sorted(os.listdir(BASELINES))
             if name.endswith(".json")] if os.path.isdir(BASELINES) else []
    return files + [name for name in config()["baseline_files"] if os.path.isfile(os.path.join(ROOT, name))]


def check() -> int:
    print("=== Baselines may only shrink (vs. merge base) ===")
    base = merge_base()
    if not base:
        print(f"  No merge base (main branch: {base_ref() or 'not found'}); skipped. Set base_ref in lint.json.")
        return 0
    try:
        approved = approvals(base)
        moves = renames()
        errors = []
        for file in baseline_files():
            previous = git("show", f"{base}:{file}")
            before = follow_renames(rules(previous), moves) if previous else {}
            with open(os.path.join(ROOT, file), encoding="utf-8") as handle:
                current_rules = rules(handle.read())
            for rule, current in current_rules.items():
                old = before.get(rule, Counter())
                added = current - old
                if not added:
                    continue
                label = f"{file}:{rule}"
                if rule not in before and label in approved:
                    print(f"  First freeze allowed: {label} ({approved[label]})")
                    continue
                for path in sorted(added)[:20]:
                    location = " / ".join(path[1:]) or "count"
                    errors.append(f"  {label} | {location} | {old[path]} -> {current[path]}")
        if errors:
            print("\n".join(errors))
            print("  Baseline grew; blocked. Fix the code so the numbers go back down. The first freeze of a new rule "
                  "needs a commit message line: baseline-grow: <file:key> <reason>.")
            return 1
        print("  No new baseline entries or count growth.")
        return 0
    except (OSError, ValueError) as error:
        print(f"  Cannot compare baselines: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(check())
