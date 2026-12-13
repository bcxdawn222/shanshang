#!/usr/bin/env python
"""Append one row to a run's decision log (TSV), so a reviewer can trust long or unattended work afterwards.

  python scripts/dev/decision-log.py <phase> <decision> <why> <evidence> <result> [--log .kh/tmp/decisions.tsv]
  python scripts/dev/decision-log.py --route "mode=kh-start; playbooks=...; gates=..." [--log ...]
  python scripts/dev/decision-log.py --route [--log ...]       print the latest persisted route and gates
  python scripts/dev/decision-log.py --show [--log ...]        print the log as aligned columns (with active route)

Columns: ts, phase, decision, why, evidence, result. One row per decision point (a fork chosen, a unit done with its
check result, a pivot or revert and its trigger, a blocker), not per action. Evidence is a pointer (commit,
``file:line``, an evidence path), never a paragraph. The log is append-only: a wrong call gets a new row that
supersedes it. Phase ``start`` marks a run that picks up a log someone else wrote.

The script stamps the time, writes the header on first use, turns tabs and newlines inside cells into spaces, and
prefixes a cell starting with ``=``, ``+``, ``-`` or ``@`` with a quote so a spreadsheet never runs it as a formula.
The default log lives in ``.kh/tmp/`` (git-ignored); commit a copy only when a reviewer needs the trail.
"""

from __future__ import annotations

import argparse
import datetime
import os
import sys

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DEFAULT = os.path.join(".kh", "tmp", "decisions.tsv")
COLUMNS = ("ts", "phase", "decision", "why", "evidence", "result")


def cell(text: str) -> str:
    text = " ".join(str(text).replace("\t", " ").split())
    return "'" + text if text[:1] in ("=", "+", "-", "@") else text


def latest_route(rows: list[list[str]]) -> str:
    """Return the most recent ``phase=route`` decision cell, or '' if none exists."""
    for row in reversed(rows[1:]):
        if len(row) >= 3 and row[1] == "route":
            return row[2]
    return ""


def _read_rows(path: str) -> list[list[str]] | None:
    if not os.path.isfile(path):
        print(f"No log at {os.path.relpath(path, ROOT)}")
        return None
    with open(path, encoding="utf-8") as handle:
        return [line.rstrip("\n").split("\t") for line in handle if line.strip()]


def show(path: str) -> int:
    rows = _read_rows(path)
    if rows is None:
        return 1
    route = latest_route(rows)
    if route:
        print(f"Active route: {route}")
    widths = [min(40, max(len(row[i]) for row in rows if i < len(row))) for i in range(len(COLUMNS))]
    for row in rows:
        print("  ".join(value[:40].ljust(width) for value, width in zip(row, widths)).rstrip())
    return 0


def append_row(path: str, cells: list[str]) -> None:
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    new = not os.path.isfile(path) or os.path.getsize(path) == 0
    ts = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with open(path, "a", encoding="utf-8", newline="\n") as handle:
        if new:
            handle.write("\t".join(COLUMNS) + "\n")
        handle.write("\t".join([ts, *(cell(c) for c in cells)]) + "\n")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("cells", nargs="*", metavar="phase decision why evidence result")
    parser.add_argument("--log", default=DEFAULT)
    parser.add_argument("--show", action="store_true")
    parser.add_argument("--route", nargs="?", const="", default=None,
                        help="persist active mode/playbooks/gates as a route row, or print the latest route when empty")
    args = parser.parse_args()
    path = os.path.join(ROOT, args.log)
    if args.show:
        return show(path)
    if args.route is not None:
        if args.route.strip():
            append_row(path, ["route", args.route, "active route and mandatory phase gates", "kh-start", "active"])
            print(f"Logged route to {os.path.relpath(path, ROOT)}")
            return 0
        rows = _read_rows(path)
        if rows is None:
            return 1
        route = latest_route(rows)
        if not route:
            print(f"No route recorded in {os.path.relpath(path, ROOT)}")
            return 1
        print(route)
        return 0
    if len(args.cells) != 5:
        parser.error("give exactly five cells: phase decision why evidence result (quote each one)")
    append_row(path, args.cells)
    print(f"Logged to {os.path.relpath(path, ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
