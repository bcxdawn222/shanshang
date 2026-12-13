#!/usr/bin/env python
"""One command runs every "may only get better" check.

Checks spread over several scripts are no checks at all: nobody remembers which ones to run before a commit.
So there is exactly one entry point. Rules live in ``scripts/lint/rules/``, one rule per file, auto-discovered.
Standard library only, no database or build tool needed; runs in seconds. Each rule prints its time, and a rule over
``rule_budget_seconds`` (lint.json, default 5) is named at the end, so a slow rule is fixed before people skip the gate.

Usage (from the repo root):
  python scripts/check-lint.py            # all rules; exit code 1 if anything got worse
  python scripts/check-lint.py --save     # tighten baselines to current counts (run after improving; commit only the ones you tightened)
  python scripts/check-lint.py --ci       # also: no baseline file may be larger than at the merge base (baseline_ratchet)
"""

from __future__ import annotations

import argparse
import contextlib
import importlib
import io
import os
import sys
import time

# Always print UTF-8: the Windows console defaults to a legacy code page, and these logs are read by others.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

HERE = os.path.dirname(os.path.abspath(__file__))
# With -I the script directory is not on sys.path and the rules package fails to import; add it explicitly.
if HERE not in sys.path:
    sys.path.insert(0, HERE)

from lint import RULES  # noqa: E402
from lint._base import config  # noqa: E402
from lint.baseline_ratchet import check as check_baseline_growth  # noqa: E402


def run_rule(name: str, save: bool) -> tuple[str, list[str], float]:
    """Run one rule module and capture the status lines it prints and its time (called inside the process pool)."""
    if HERE not in sys.path:
        sys.path.insert(0, HERE)
    start = time.perf_counter()
    module = importlib.import_module(name)
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        problems = module.check(save)
    return buffer.getvalue(), problems, time.perf_counter() - start


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--save", action="store_true", help="tighten baselines to the current counts")
    parser.add_argument("--ci", action="store_true", help="also check no baseline file grew since the merge base")
    args = parser.parse_args()
    started = time.perf_counter()

    # In check mode rules run in parallel (text scanning is CPU-bound; a process pool sidesteps the GIL).
    # --save writes baseline files, so it runs serially.
    if args.save or len(RULES) < 2:
        results = [run_rule(rule.__name__, args.save) for rule in RULES]
    else:
        from concurrent.futures import ProcessPoolExecutor

        with ProcessPoolExecutor(max_workers=min(len(RULES), os.cpu_count() or 4)) as pool:
            futures = [pool.submit(run_rule, rule.__name__, False) for rule in RULES]
            results = [future.result() for future in futures]

    failed = False
    budget = float(config().get("rule_budget_seconds", 5))
    slow = []
    for rule, (printed, problems, seconds) in zip(RULES, results):
        print(f"=== {rule.TITLE} ({seconds:.2f}s) ===")
        if printed.strip():
            print(printed.rstrip())
        for problem in problems:
            failed = True
            print("  x " + problem)
        if seconds > budget:
            slow.append(f"{rule.__name__.rsplit('.', 1)[-1]} {seconds:.1f}s")
        print()

    if args.ci and check_baseline_growth() != 0:
        failed = True

    print(f"Gate took {time.perf_counter() - started:.1f}s.")
    if slow:
        # A slow gate gets skipped. Name the rule so its owner makes it faster (scan fewer files, read git once);
        # raising rule_budget_seconds in lint.json hides the cost instead (skill kh-perf).
        print(f"Slow rules (over the {budget:g}s budget): {', '.join(slow)}. Make them faster; see skill kh-perf.",
              file=sys.stderr)

    if failed:
        print("Some checks failed. Baselines may only shrink: fix the code; do not add exemptions, rebuild baselines "
              "or loosen criteria (kh-start, gate-red playbook).", file=sys.stderr)
        return 1
    print("All checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
