#!/usr/bin/env python
"""Prepare blind side-by-side runs of two versions of the project's skills, then unblind and clean up.

  python scripts/dev/skill-ab.py prepare --a <ref> --b <ref> [--runs 2] [--base HEAD] [--path .agents/skills ...]
  python scripts/dev/skill-ab.py collect <run-id>      each checkout's diff -> the key folder, by label
  python scripts/dev/skill-ab.py unblind <run-id>      which label ran which version
  python scripts/dev/skill-ab.py cleanup <run-id>      remove the checkouts (the key folder stays)

``prepare`` makes ``runs`` checkouts per version outside the repo, in folders with ordinary project names, each a
detached worktree of ``--base`` with the skill paths taken from ``--a`` or ``--b`` and committed, so ``git status`` is
clean. Anything that would tell a candidate it is being measured is removed and committed away: this helper, the
kh-skill-test skill and its Claude entry, ``evals/`` and ``.kh/``. Labels (p1, p2, ...) are shuffled; the mapping
is written only to ``.kh/tmp/skill-ab/<run-id>/key.json`` in this repo, which candidates and the judge never see.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import random
import shutil
import subprocess
import sys
import tempfile

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
KEYS = os.path.join(ROOT, ".kh", "tmp", "skill-ab")
DEFAULT_PATHS = [".agents/skills", ".claude/skills", "AGENTS.md", "CLAUDE.md"]
LEAKS = ["scripts/dev/skill-ab.py", ".agents/skills/kh-skill-test", ".claude/skills/kh-skill-test", "evals", ".kh"]
NAMES = ["orders-portal", "ledger-sync", "field-service", "parts-catalog", "billing-hub", "crm-lite", "dispatch-board",
         "stock-keeper", "visit-planner", "claims-desk"]


def git(*args: str, cwd: str = ROOT, check: bool = True) -> str:
    result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if check and result.returncode != 0:
        raise SystemExit(f"git {' '.join(args)}: {result.stderr.strip()}")
    return result.stdout


def key_path(run_id: str) -> str:
    return os.path.join(KEYS, run_id, "key.json")


def load_key(run_id: str) -> dict:
    try:
        with open(key_path(run_id), encoding="utf-8") as handle:
            return json.load(handle)
    except OSError:
        raise SystemExit(f"No run {run_id} under {os.path.relpath(KEYS, ROOT)}")


def cmd_prepare(args) -> int:
    base = git("rev-parse", args.base).strip()
    refs = {"A": git("rev-parse", args.a).strip(), "B": git("rev-parse", args.b).strip()}
    run_id = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    parent = tempfile.mkdtemp(prefix="work-")
    slots = [variant for variant in ("A", "B") for _ in range(args.runs)]
    random.shuffle(slots)
    names = random.sample(NAMES, k=min(len(NAMES), len(slots)))
    entries = []
    for number, variant in enumerate(slots, 1):
        label = f"p{number}"
        path = os.path.join(parent, f"{names[(number - 1) % len(names)]}-{random.randint(100, 999)}")
        git("worktree", "add", "--detach", path, base)
        present = [p for p in args.path if git("ls-tree", "--name-only", refs[variant], "--", p).strip()]
        if present:
            git("checkout", refs[variant], "--", *present, cwd=path)
        for leak in LEAKS:
            target = os.path.join(path, leak)
            if os.path.isdir(target):
                shutil.rmtree(target, ignore_errors=True)
            elif os.path.isfile(target):
                os.remove(target)
        git("add", "-A", cwd=path)
        git("-c", "user.name=dev", "-c", "user.email=dev@example.invalid", "commit", "-q", "--allow-empty", "-m",
            "wip", cwd=path)
        entries.append({"label": label, "variant": variant, "ref": refs[variant], "path": path,
                        "start": git("rev-parse", "HEAD", cwd=path).strip()})
    os.makedirs(os.path.dirname(key_path(run_id)))
    with open(key_path(run_id), "w", encoding="utf-8") as handle:
        json.dump({"run": run_id, "base": base, "a": refs["A"], "b": refs["B"], "parent": parent, "entries": entries},
                  handle, indent=2)
    print(f"Run {run_id}: {len(entries)} checkouts (labels only; the mapping is in the key file, do not open it "
          "before judging)")
    for entry in sorted(entries, key=lambda e: e["label"]):
        print(f"  {entry['label']}  {entry['path']}")
    return 0


def cmd_collect(args) -> int:
    key = load_key(args.run)
    folder = os.path.dirname(key_path(args.run))
    for entry in key["entries"]:
        if not os.path.isdir(entry["path"]):
            print(f"  {entry['label']}: checkout is gone")
            continue
        git("add", "-A", cwd=entry["path"])
        diff = git("diff", "--cached", entry["start"], cwd=entry["path"])
        out = os.path.join(folder, f"{entry['label']}.diff")
        with open(out, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(diff)
        print(f"  {entry['label']}: {len(diff.splitlines())} diff lines -> {os.path.relpath(out, ROOT)}")
    return 0


def cmd_unblind(args) -> int:
    key = load_key(args.run)
    names = {"A": f"a ({key['a'][:10]})", "B": f"b ({key['b'][:10]})"}
    for entry in sorted(key["entries"], key=lambda e: e["label"]):
        print(f"  {entry['label']}: version {names[entry['variant']]}")
    return 0


def cmd_cleanup(args) -> int:
    key = load_key(args.run)
    for entry in key["entries"]:
        if os.path.isdir(entry["path"]):
            git("worktree", "remove", "--force", entry["path"], check=False)
        print(f"  {entry['label']}: removed")
    git("worktree", "prune")
    shutil.rmtree(key["parent"], ignore_errors=True)
    print(f"Key, diffs and notes stay in {os.path.relpath(os.path.dirname(key_path(args.run)), ROOT)}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("prepare")
    p.add_argument("--a", required=True, help="git ref with the first version of the skills")
    p.add_argument("--b", required=True, help="git ref with the second version")
    p.add_argument("--runs", type=int, default=2, help="checkouts per version")
    p.add_argument("--base", default="HEAD", help="the code every checkout starts from")
    p.add_argument("--path", action="append", help=f"paths taken from the version refs (default {DEFAULT_PATHS})")
    p.set_defaults(fn=cmd_prepare)
    for name, fn in (("collect", cmd_collect), ("unblind", cmd_unblind), ("cleanup", cmd_cleanup)):
        p = sub.add_parser(name)
        p.add_argument("run")
        p.set_defaults(fn=fn)
    args = parser.parse_args()
    if getattr(args, "path", None) is None and args.command == "prepare":
        args.path = DEFAULT_PATHS
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
