#!/usr/bin/env python
"""Audit every git worktree and, with --apply, remove the ones in the ``safe`` bucket. Read-only by default.

Classifies every worktree by size, merge state, uncommitted work, remote/PR state, and the most recent chat that
operated in it. Prints a table sorted by size with a suggested bucket. Deletion stays a human-gated step in the
worktree-cleanup playbook: without --apply nothing is deleted.

Usage: worktree-prune.py [-b|--base <ref>] [--into <ref>]... [--pin <path>]... [--no-chats] [--no-fetch]
                         [--apply [--delete-branches] [--include-scratch]] [repo-path]

  repo-path        defaults to the current repo.
  -b, --base       the ref the MERGED column checks against (e.g. origin/integration). Without it the base is
                   origin/HEAD, then origin/main, then origin/master. origin/HEAD is the remote's default branch,
                   not necessarily the branch PRs merge into; pass -b when they differ.
  --into <ref>     an extra ref whose patches count as landed (cherry-picks count); repeatable.
  --pin <path>     a worktree the user has pinned or has an active chat in; repeatable. The pinned set wins: a
                   pinned worktree is bucketed hold-pinned and --apply never removes it.
  --no-chats       skip the LAST_CHAT transcript scan, which is slow. LAST_CHAT shows ``skipped`` and no row can
                   land in verify-recent-chat, so confirm usage some other way before --apply.
  --no-fetch       do not fetch the base ref first (the fetch is best-effort and only updates origin/<base>).
  --apply          remove the ``safe`` worktrees with ``git worktree remove``. The main worktree, the current one,
                   locked and pinned worktrees are never removed. A worktree whose only changes are untracked
                   scratch is removed only with --include-scratch (its files are listed first).
  --delete-branches  with --apply, also delete the branch of a removed worktree when MERGED is YES.

Columns: SIZE, AGE (days since the HEAD commit), MERGED (YES when HEAD is an ancestor of the base, its patches are
all in the base or an --into ref, or its PR is merged), DIRTY (clean, wip:N tracked edits, scratch:N untracked),
REMOTE (pushed, aheadN, detached, no-remote), PR (#N/state from ``gh pr list``), LAST_CHAT (day of the newest Claude
Code or Codex session that touched the worktree), BUCKET.

Buckets, in order: hold-pinned (--pin), hold-wip (tracked edits), hold-open-pr (open or draft PR),
verify-recent-chat (a chat within 4 days), safe (merged, or has any PR), review (everything else).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

RECENT_DAYS = 4
HEADER = ["SIZE", "AGE", "MERGED", "DIRTY", "REMOTE", "PR", "LAST_CHAT", "BUCKET", "WORKTREE"]


def git(*args, cwd=None, check=True):
    result = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8",
                            errors="replace")
    if check and result.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {result.stderr.strip()}")
    return result.stdout


def git_ok(*args, cwd=None):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, encoding="utf-8",
                          errors="replace").returncode == 0


def warn(message):
    print(f"warn: {message}", file=sys.stderr)


def worktrees():
    """Parse ``git worktree list --porcelain``; the first entry is the main worktree."""
    items, current = [], {}
    for line in git("worktree", "list", "--porcelain").splitlines() + [""]:
        if not line:
            if current:
                items.append(current)
            current = {}
            continue
        key, _, value = line.partition(" ")
        if key == "worktree":
            current["path"] = value
        elif key == "HEAD":
            current["head"] = value
        elif key == "branch":
            current["branch"] = value.removeprefix("refs/heads/")
        elif key in ("locked", "bare", "prunable"):
            current[key] = True
    return items


def same_path(left, right):
    return os.path.normcase(os.path.abspath(left)) == os.path.normcase(os.path.abspath(right))


def resolve_base(requested):
    """The ref MERGED checks against: -b, else origin/HEAD, origin/main, origin/master."""
    if requested:
        return requested, False
    head = git("symbolic-ref", "--short", "refs/remotes/origin/HEAD", check=False).strip()
    for candidate in (head, "origin/main", "origin/master"):
        if candidate and git_ok("rev-parse", "--verify", "--quiet", f"{candidate}^{{commit}}"):
            return candidate, True
    raise RuntimeError("no base ref (origin/HEAD, origin/main, origin/master all missing); pass -b <ref>")


def fetch_base(base, enabled):
    """Best-effort: the base may name a branch not fetched yet. The explicit refspec creates it in a single-branch clone."""
    if enabled and base.startswith("origin/"):
        branch = base.removeprefix("origin/")
        if not git_ok("fetch", "origin", f"+refs/heads/{branch}:refs/remotes/{base}", "--quiet"):
            warn(f"could not fetch {base}; merged column may be stale")
    if not git_ok("rev-parse", "--verify", "--quiet", f"{base}^{{commit}}"):
        raise RuntimeError(f"base ref not found: {base}")


def run_gh(args):
    """stdout of ``gh <args>``, or None when gh is missing or fails. Tests replace this."""
    try:
        result = subprocess.run(["gh", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    except OSError:
        return None
    return result.stdout if result.returncode == 0 else None


def read_prs(gh=None):
    """PR state by branch, read once: {branch: (number, state)} with a lowercase state (open, draft, merged, closed).

    Squash-merged branches are not ancestors of the base, so PR state is the real signal; the ancestor check only
    catches fast-forward and rebase merges. gh lists the newest PR first and the first one per branch wins.
    """
    raw = (gh or run_gh)(["pr", "list", "--author", "@me", "--state", "all", "--limit", "1000",
                          "--json", "number,state,headRefName,isDraft"])
    if raw is None:
        return None
    try:
        entries = json.loads(raw or "[]")
    except ValueError:
        return None
    prs = {}
    for entry in entries:
        state = str(entry.get("state", "")).lower()
        if state == "open" and entry.get("isDraft"):
            state = "draft"
        prs.setdefault(entry.get("headRefName"), (entry.get("number"), state))
    return prs


def open_commits(head, targets):
    """Commits on ``head`` whose patch is in none of ``targets`` (marked '+' by ``git cherry``)."""
    missing = None
    for target in targets:
        lines = git("cherry", target, head, check=False).splitlines()
        pending = {line[2:] for line in lines if line.startswith("+ ")}
        missing = pending if missing is None else missing & pending
        if not missing:
            return set()
    return missing or set()


def tree_size(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.lstat(os.path.join(root, name)).st_size
            except OSError:
                pass
    return total


def human_size(size):
    value = float(size)
    for unit in ("B", "K", "M", "G"):
        if value < 1024 or unit == "G":
            return f"{value:.0f}{unit}" if unit == "B" or value >= 10 else f"{value:.1f}{unit}"
        value /= 1024
    return f"{size}B"


def dirty_state(path):
    """(label, untracked files): clean, wip:N for tracked edits, scratch:N for untracked only."""
    lines = [line for line in git("status", "--porcelain", cwd=path, check=False).splitlines() if line]
    if not lines:
        return "clean", []
    tracked = [line for line in lines if not line.startswith("??")]
    if tracked:
        return f"wip:{len(tracked)}", []
    return f"scratch:{len(lines)}", [line[3:] for line in lines]


def remote_state(path, branch, head):
    if not branch:
        return "detached"
    if not git_ok("show-ref", "--verify", "--quiet", f"refs/remotes/origin/{branch}", cwd=path):
        return "no-remote"
    if git("rev-parse", f"origin/{branch}", cwd=path, check=False).strip() == head:
        return "pushed"
    return f"ahead{git('rev-list', '--count', f'origin/{branch}..HEAD', cwd=path, check=False).strip() or '?'}"


def home():
    return os.path.expanduser("~")


def day(timestamp):
    return time.strftime("%Y-%m-%d", time.localtime(timestamp))


def claude_slug(path):
    return re.sub(r"[^A-Za-z0-9]", "-", path)


def path_pattern(path):
    """Bytes pattern for the worktree path in a transcript, followed by a separator or a quote, so ``wt-482`` does
    not match ``wt-482-r37``. Covers forward slashes, backslashes, and the doubled backslashes of JSON."""
    forward = path.replace("\\", "/").rstrip("/")
    back = forward.replace("/", "\\")
    variants = {forward, back, back.replace("\\", "\\\\")}
    body = b"|".join(re.escape(variant.encode("utf-8")) for variant in sorted(variants, key=len, reverse=True))
    return re.compile(b"(?:" + body + b")[/\\\\\"]", re.IGNORECASE if os.name == "nt" else 0)


def newest_claude_session(directories, pattern, newer_than):
    """Newest Claude Code transcript under ``directories`` that mentions the worktree. Newest first, so it stops early."""
    files = []
    for directory in directories:
        if os.path.isdir(directory):
            for name in os.listdir(directory):
                if name.endswith(".jsonl"):
                    full = os.path.join(directory, name)
                    files.append((os.path.getmtime(full), full))
    for mtime, full in sorted(files, reverse=True):
        if mtime <= newer_than:
            break
        try:
            with open(full, "rb") as handle:
                if pattern.search(handle.read()):
                    return mtime
        except OSError:
            continue
    return newer_than


def codex_cwd(full):
    try:
        with open(full, encoding="utf-8", errors="replace") as handle:
            for _ in range(5):
                line = handle.readline()
                if not line:
                    break
                try:
                    cwd = (json.loads(line).get("payload") or {}).get("cwd")
                except (ValueError, AttributeError):
                    continue
                if cwd:
                    return cwd
    except OSError:
        pass
    return None


def under(path, root):
    path, root = os.path.normcase(os.path.abspath(path)), os.path.normcase(os.path.abspath(root))
    return path == root or path.startswith(root.rstrip("\\/") + os.sep)


def newest_codex_session(worktree, newer_than):
    """Newest Codex rollout (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl) whose payload.cwd is in the worktree."""
    root = os.path.join(home(), ".codex", "sessions")
    files = []
    for base, _dirs, names in os.walk(root):
        for name in names:
            if name.startswith("rollout-") and name.endswith(".jsonl"):
                full = os.path.join(base, name)
                files.append((os.path.getmtime(full), full))
    for mtime, full in sorted(files, reverse=True):
        if mtime <= newer_than:
            break
        cwd = codex_cwd(full)
        if cwd and under(cwd, worktree):
            return mtime
    return newer_than


def last_chat(main_path, worktree):
    """Timestamp of the newest Claude Code or Codex session that operated in the worktree, or 0."""
    projects = os.path.join(home(), ".claude", "projects")
    directories = [os.path.join(projects, claude_slug(main_path)), os.path.join(projects, claude_slug(worktree))]
    newest = newest_claude_session(directories, path_pattern(worktree), 0)
    return newest_codex_session(worktree, newest)


def choose_bucket(pinned, dirty, pr, recent, merged):
    if pinned:
        return "hold-pinned"
    if dirty.startswith("wip:"):
        return "hold-wip"
    if pr.endswith(("/open", "/draft")):
        return "hold-open-pr"
    if recent:
        return "verify-recent-chat"
    if merged or pr != "-":
        return "safe"
    return "review"


def audit(items, options, base, prs, now):
    """One row per worktree except the main one, sorted by size."""
    main_path, here = items[0]["path"], git("rev-parse", "--show-toplevel").strip()
    targets = [base, *options.into]
    rows = []
    for item in items[1:]:
        path = item["path"]
        row = {"item": item, "path": path, "scratch_files": [], "skip": None}
        if same_path(path, here):
            row["skip"] = "current worktree"
        elif item.get("locked"):
            row["skip"] = "locked"
        elif item.get("bare"):
            row["skip"] = "bare"
        pinned = any(same_path(path, pin) for pin in options.pin)
        branch = item.get("branch", "")
        pr = "-"
        if branch and prs and branch in prs:
            pr = f"#{prs[branch][0]}/{prs[branch][1]}"
        if item.get("prunable") or not os.path.isdir(path):
            row.update(size=0, age="?", merged="YES" if pr.endswith("/merged") else "no", dirty="missing",
                       remote="-", pr=pr, last="-", missing=True)
            row["bucket"] = "hold-pinned" if pinned else "safe"
            rows.append(row)
            continue
        head = item.get("head") or git("rev-parse", "HEAD", cwd=path, check=False).strip()
        stamp = git("log", "-1", "--format=%ct", "HEAD", cwd=path, check=False).strip()
        age = f"{(now - int(stamp)) // 86400}d" if stamp.isdigit() and int(stamp) > 0 else "?"
        merged = (git_ok("merge-base", "--is-ancestor", head, base, cwd=path) or not open_commits(head, targets)
                  or pr.endswith("/merged"))
        dirty, scratch_files = dirty_state(path)
        stamp_chat = 0 if options.no_chats else last_chat(main_path, path)
        recent = stamp_chat > 0 and (now - stamp_chat) // 86400 <= RECENT_DAYS
        row.update(size=tree_size(path), age=age, merged="YES" if merged else "no", dirty=dirty,
                   remote=remote_state(path, branch, head), pr=pr, scratch_files=scratch_files,
                   last="skipped" if options.no_chats else (day(stamp_chat) if stamp_chat else "-"),
                   missing=False)
        row["bucket"] = choose_bucket(pinned, dirty, pr, recent, merged)
        rows.append(row)
    rows.sort(key=lambda row: row["size"], reverse=True)
    return rows


def print_table(base, rows):
    print(f"# base: {base}")
    print("\t".join(HEADER))
    for row in rows:
        print("\t".join([human_size(row["size"]) if not row["missing"] else "-", row["age"], row["merged"], row["dirty"],
                         row["remote"], row["pr"], row["last"], row["bucket"], row["path"]]))


def apply_removals(rows, options, main_path):
    """Remove only the ``safe`` bucket. The pinned set, the current, locked and bare worktrees stay."""
    failed = 0
    for row in rows:
        if row["bucket"] != "safe":
            continue
        path, item = row["path"], row["item"]
        if row["skip"]:
            print(f"Kept {path}: {row['skip']}")
            continue
        scratch = row["dirty"].startswith("scratch:")
        if scratch and not options.include_scratch:
            print(f"Kept {path}: {len(row['scratch_files'])} untracked file(s), pass --include-scratch to drop them")
            continue
        if scratch:
            print(f"Dropping untracked files in {path}: " + ", ".join(row["scratch_files"]))
        if not row["missing"]:
            command = ["git", "worktree", "remove", *(["--force"] if scratch else []), path]
            result = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", errors="replace")
            if result.returncode != 0:
                failed += 1
                print(f"Kept {path}: {result.stderr.strip()}")
                continue
        branch = item.get("branch")
        if options.delete_branches and branch:
            if row["merged"] == "YES":
                git("branch", "-D", branch, cwd=main_path, check=False)
            else:
                print(f"Kept branch {branch}: not merged")
        print(f"Removed {path}")
    git("worktree", "prune")
    return 1 if failed else 0


def parse(argv):
    parser = argparse.ArgumentParser(description="Audit git worktrees; --apply removes the safe bucket",
                                     formatter_class=argparse.RawDescriptionHelpFormatter, epilog=__doc__)
    parser.add_argument("repo", nargs="?", help="repo path (default: the current repo)")
    parser.add_argument("-b", "--base", help="ref the MERGED column checks against")
    parser.add_argument("--into", action="append", default=[], help="extra ref whose patches count as landed")
    parser.add_argument("--pin", action="append", default=[], help="pinned worktree path; never removed")
    parser.add_argument("--no-chats", action="store_true", help="skip the slow LAST_CHAT transcript scan")
    parser.add_argument("--no-fetch", action="store_true", help="do not fetch the base ref")
    parser.add_argument("--apply", action="store_true", help="remove the safe worktrees")
    parser.add_argument("--delete-branches", action="store_true", help="with --apply, delete merged branches too")
    parser.add_argument("--include-scratch", action="store_true", help="with --apply, remove scratch:N worktrees too")
    return parser.parse_args(argv)


def main(argv=None):
    options = parse(sys.argv[1:] if argv is None else argv)
    try:
        if options.repo:
            os.chdir(options.repo)
        root = git("rev-parse", "--show-toplevel", check=False).strip()
        if not root:
            print(f"error: not a git repo: {options.repo or os.getcwd()}", file=sys.stderr)
            return 1
        os.chdir(root)
        base, guessed = resolve_base(options.base)
        if guessed:
            warn(f"no -b given; MERGED checks against {base}")
        fetch_base(base, not options.no_fetch)
        for target in options.into:
            if not git_ok("rev-parse", "--verify", "--quiet", f"{target}^{{commit}}"):
                raise RuntimeError(f"--into ref not found: {target}")
        items = worktrees()
        prs = read_prs()
        if prs is None:
            warn("gh could not read PRs; the PR column is '-' and squash-merged branches will look unmerged")
        rows = audit(items, options, base, prs, int(time.time()))
        print_table(base, rows)
        if not options.apply:
            print("Read-only audit; add --apply to remove the safe bucket")
            return 0
        return apply_removals(rows, options, items[0]["path"])
    except RuntimeError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
