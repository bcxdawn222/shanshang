#!/usr/bin/env python
"""Watch one pull request, a connected stack, or an immutable queued stack. Python 3.10+, standard library only.

GitHub is read through the ``gh`` CLI (``gh api graphql``, ``gh pr view``, ``gh pr checks``, ``gh pr list``). Output is
JSON (NDJSON while polling) by default; ``--pretty`` renders human text. Every event carries ``schemaVersion``,
``sequence``, ``observedAt``, ``mode`` and ``kind``; a terminal event also carries ``terminal: true`` and ``exitCode``.

  python scripts/dev/watch-pr.py --pr 42                                  single PR: poll until it is ready or blocked
  python scripts/dev/watch-pr.py --pr 42 --status-only                    one status table, exit 0 (babysit "check" mode)
  python scripts/dev/watch-pr.py --pr 42 --stack                          the connected open stack that holds PR 42
  python scripts/dev/watch-pr.py --queued-stack --stack-prs 10,11,12      frozen bottom-to-top queue; waits for all to merge

Options: --owner --repo --pr --stack --queued-stack --stack-prs <n,...> --interval 60 --sweep-interval 300
--timeout 0 (0 disables) --max-query-errors 5 --status-only --allow-draft --pretty.
Without --owner/--repo/--pr the repository and PR come from ``git remote get-url origin`` and ``gh pr view``.

Exit codes:
  0  READY (single or stack), COMPLETE (queued stack all merged), or STATUS (--status-only)
  2  BLOCKER merge-conflicts       3  BLOCKER review-threads        4  BLOCKER failing-checks (incl. GitHub refusal)
  5  TIMEOUT                       6  BLOCKER merge-gate (closed without merge, draft, changes requested)
  7  BLOCKER status-query (the GitHub read failed past --max-query-errors, or cannot be retried)
  64 usage error
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Any, Callable, NamedTuple
from urllib.parse import urlsplit

REVIEW_THREADS_QUERY = (
    "\nquery ReviewThreads($owner: String!, $repo: String!, $pr: Int!, $after: String) {\n  repository(owner: $owner, name: $repo) {\n    pullRequest(number: $pr) {\n      reviewThreads(first: 100, after: $after) {\n        pageInfo {\n          hasNextPage\n          endCursor\n        }\n        nodes {\n          id\n          isResolved\n          comments(first: 10) {\n            nodes {\n              body\n              createdAt\n              path\n              line\n              author { login }\n            }\n          }\n        }\n      }\n    }\n  }\n}\n"
)
PR_COMMIT_STATUS_QUERY = (
    "\nquery PrCommitStatuses($owner: String!, $repo: String!, $pr: Int!) {\n  repository(owner: $owner, name: $repo) {\n    pullRequest(number: $pr) {\n      commits(last: 50) {\n        nodes {\n          commit {\n            oid\n            statusCheckRollup {\n              state\n            }\n          }\n        }\n      }\n    }\n  }\n}\n"
)
PR_CHECK_ROLLUP_QUERY = (
    "\nquery PrCheckRollup($owner: String!, $repo: String!, $pr: Int!, $after: String) {\n  repository(owner: $owner, name: $repo) {\n    pullRequest(number: $pr) {\n      commits(last: 1) {\n        nodes {\n          commit {\n            statusCheckRollup {\n              contexts(first: 100, after: $after) {\n                pageInfo {\n                  hasNextPage\n                  endCursor\n                }\n                nodes {\n                  __typename\n                  ... on CheckRun {\n                    name\n                    status\n                    conclusion\n                    detailsUrl\n                  }\n                  ... on StatusContext {\n                    context\n                    state\n                    targetUrl\n                  }\n                }\n              }\n            }\n          }\n        }\n      }\n    }\n  }\n}\n"
)

EX_USAGE = 64

MERGE_STATES = ("BEHIND", "BLOCKED", "CLEAN", "CONFLICTING", "DIRTY", "DRAFT", "HAS_HOOKS", "UNKNOWN", "UNSTABLE")
ROLLUP_STATES = ("ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS")
REVIEW_DECISIONS = ("APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED")
AUTOMATION_TOKENS = ("cursor", "review bot", "security review", "pr review automation", "review automation")

Json = dict[str, Any]
_UNSET = object()


# ---------------------------------------------------------------------------------------------------------------------
# Types and parsing helpers
# ---------------------------------------------------------------------------------------------------------------------


def parse_pr_number(value: Any, label: str = "PR number") -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != int(value) or value <= 0:
        raise ValueError(f"{label} must be a positive integer")
    return int(value)


def non_empty(items: Any) -> list | None:
    items = list(items)
    return None if not items else items


def js(value: Any) -> str:
    """Render a value the way a JavaScript template literal would (null, true, false)."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    return str(value)


@dataclass(frozen=True)
class PollingOptions:
    interval: float = 60
    sweep_interval: float = 300
    timeout: float = 0
    max_query_errors: int = 5
    allow_draft: bool = False


class WatcherQueryError(Exception):
    """A GitHub read failed. ``failure`` is the QueryFailure record: kind, retryable, detail and optional code/rawValue."""

    def __init__(self, failure: Json):
        super().__init__(failure["detail"])
        self.failure = failure


class ChecksUnavailable(WatcherQueryError):
    def __init__(self, detail: str):
        super().__init__({"kind": "checks-unavailable", "retryable": True, "detail": detail})


class CommandResult(NamedTuple):
    code: int
    stdout: str
    stderr: str


def first_line(value: str) -> str:
    stripped = value.strip()
    return re.split(r"\r?\n", stripped, maxsplit=1)[0][:240] if stripped else ""


def run_command(argv: list[str]) -> CommandResult:
    try:
        done = subprocess.run(
            argv, stdin=subprocess.DEVNULL, capture_output=True, text=True, encoding="utf-8", errors="replace"
        )
    except OSError as error:
        raise WatcherQueryError(
            {"kind": "command-exit", "retryable": False, "code": 127, "detail": f"cannot run {argv[0]}: {error}"}
        ) from error
    return CommandResult(done.returncode, done.stdout or "", done.stderr or "")


def parse_json(text: str, label: str) -> Any:
    try:
        return json.loads(text)
    except ValueError as error:
        raise WatcherQueryError({"kind": "json-parse", "retryable": True, "detail": f"{label}: {error}"}) from error


def raw(value: Any) -> str:
    try:
        return json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    except (TypeError, ValueError):
        return str(value)


def missing(path: str, value: Any = _UNSET) -> Any:
    if value is _UNSET:
        failure: Json = {"kind": "missing-key", "retryable": True, "detail": f"missing {path}"}
    else:
        failure = {
            "kind": "missing-key",
            "retryable": True,
            "detail": f"invalid {path}: {raw(value)}",
            "rawValue": raw(value),
        }
    raise WatcherQueryError(failure)


def key_of(obj: Json, key: str) -> Any:
    return obj.get(key, _UNSET)


def record(value: Any, path: str) -> Json:
    if not isinstance(value, dict):
        missing(path, value)
    return value


def as_list(value: Any, path: str) -> list:
    if not isinstance(value, list):
        missing(path, value)
    return value


def at(value: Any, path: list[str]) -> Any:
    current = value
    for key in path:
        obj = record(current, ".".join(path))
        if key not in obj:
            missing(".".join(path))
        current = obj[key]
    return current


def as_string(value: Any, path: str) -> str:
    if not isinstance(value, str):
        missing(path, value)
    return value


def optional_string(value: Any, path: str) -> str | None:
    return None if value is None else as_string(value, path)


def enum_value(value: Any, values: tuple[str, ...], path: str) -> str:
    if isinstance(value, str) and value in values:
        return value
    return missing(path, value)


def nullable_enum(value: Any, values: tuple[str, ...], path: str) -> str | None:
    return None if value is None else enum_value(value, values, path)


def review_decision(value: Any) -> str | None:
    # `gh pr view` reports no review decision as "", not null. Only this field does it, so the normalization stays here
    # rather than in nullable_enum, where it would stop a genuinely unexpected rollup state from failing closed.
    return nullable_enum(None if value == "" else value, REVIEW_DECISIONS, "pull request.reviewDecision")


def _github_path_parts(value: str, strip_git: bool) -> list[str] | None:
    try:
        url = urlsplit(value)
        port = url.port
    except ValueError:
        return None
    path = re.sub(r"\.git$", "", url.path) if strip_git else url.path
    parts = [part for part in path.split("/") if part]
    if (
        url.scheme != "https"
        or url.hostname != "github.com"
        or port
        or url.username
        or url.password
        or url.query
        or url.fragment
    ):
        return None
    return parts


def parse_remote(value: str) -> Json | None:
    normalized = value.strip()
    if normalized.startswith("git@github.com:"):
        normalized = f"https://github.com/{normalized[15:]}"
    if normalized.startswith("ssh://git@github.com/"):
        normalized = f"https://github.com/{normalized[21:]}"
    parts = _github_path_parts(normalized, True)
    if parts is None or len(parts) != 2:
        return None
    return {"owner": parts[0], "repo": parts[1]}


def parse_pr_url(value: str) -> Json:
    try:
        parts = _github_path_parts(value, False)
        if parts is None or len(parts) != 4 or parts[2] != "pull":
            raise ValueError("not a canonical GitHub pull URL")
        if not re.fullmatch(r"[0-9]+", parts[3]):
            raise ValueError("PR number must be a positive integer")
        return {"owner": parts[0], "repo": parts[1], "number": parse_pr_number(int(parts[3]))}
    except ValueError as error:
        raise WatcherQueryError(
            {
                "kind": "invalid-context-url",
                "retryable": False,
                "rawValue": value,
                "detail": f"could not infer owner/repo from PR URL: {value} ({error})",
            }
        ) from error


def check_details(value: Json, name_key: str) -> Json:
    link = value.get("link")
    if not isinstance(link, str):
        link = value.get("detailsUrl") if isinstance(value.get("detailsUrl"), str) else ""
    return {
        "name": as_string(key_of(value, name_key), name_key),
        "description": value["description"] if isinstance(value.get("description"), str) else "",
        "link": link,
        "workflow": value["workflow"] if isinstance(value.get("workflow"), str) else "",
    }


def gate_or(kind: str, details: Json, reported_state: str) -> Json:
    """Every read path classifies the owner-approval gate here, so the rule has one home.

    A gate that is pending or waits on an owner approval must not count as pending or failed, or the watcher waits on
    a human.
    """
    if details["name"] == "Code Review Gate":
        return {**details, "kind": "code-review-gate", "name": "Code Review Gate", "reportedState": reported_state}
    return {**details, "kind": kind, "reportedState": reported_state}


def parse_fast_check(value: Any) -> Json:
    obj = record(value, "check")
    details = check_details(obj, "name")
    state = as_string(key_of(obj, "state"), "check.state").upper()
    bucket = as_string(key_of(obj, "bucket"), "check.bucket")
    if state == "ACTION_REQUIRED":
        return gate_or("failed", details, state)
    if bucket == "fail" or state in ("FAILURE", "ERROR"):
        return {**details, "kind": "failed", "reportedState": state}
    if bucket == "pending":
        return gate_or("pending", details, state)
    if bucket == "pass":
        return {**details, "kind": "passed", "reportedState": state}
    if bucket == "skipping":
        return {**details, "kind": "skipped", "reportedState": state}
    return {**details, "kind": "failed", "reportedState": state}


def map_rollup_node(value: Any) -> Json | None:
    obj = record(value, "rollup node")
    typename = obj.get("__typename")
    if typename not in ("CheckRun", "StatusContext"):
        return None
    details = check_details(obj, "name" if typename == "CheckRun" else "context")
    link = obj["targetUrl"] if isinstance(obj.get("targetUrl"), str) else details["link"]
    if typename == "CheckRun":
        status = obj["status"].upper() if isinstance(obj.get("status"), str) else ""
        conclusion = obj["conclusion"].upper() if isinstance(obj.get("conclusion"), str) else ""
        if status != "COMPLETED":
            return gate_or("pending", {**details, "link": link}, "PENDING")
        if conclusion == "SUCCESS":
            return {**details, "link": link, "kind": "passed", "reportedState": "SUCCESS"}
        if conclusion in ("NEUTRAL", "SKIPPED"):
            return {**details, "link": link, "kind": "skipped", "reportedState": conclusion}
        if conclusion == "ACTION_REQUIRED":
            return gate_or("failed", {**details, "link": link}, conclusion)
        return {**details, "link": link, "kind": "failed", "reportedState": "FAILURE"}
    state = obj["state"].upper() if isinstance(obj.get("state"), str) else ""
    if state in ("PENDING", "EXPECTED"):
        return gate_or("pending", {**details, "link": link}, "PENDING")
    if state == "SUCCESS":
        return {**details, "link": link, "kind": "passed", "reportedState": state}
    return {**details, "link": link, "kind": "failed", "reportedState": state or "FAILURE"}


def parse_comment(value: Any) -> Json:
    obj = record(value, "review comment")
    author_value = key_of(obj, "author")
    author = None if author_value is None else record(author_value, "review comment.author")
    line_value = key_of(obj, "line")
    if line_value is None:
        line = None
    elif isinstance(line_value, bool) or not isinstance(line_value, (int, float)) or line_value != int(line_value):
        line = missing("review comment.line", line_value)
    else:
        line = int(line_value)
    return {
        "authorLogin": None
        if author is None
        else optional_string(key_of(author, "login"), "review comment.author.login"),
        "body": as_string(key_of(obj, "body"), "review comment.body"),
        "path": optional_string(key_of(obj, "path"), "review comment.path"),
        "line": line,
        "createdAt": as_string(key_of(obj, "createdAt"), "review comment.createdAt"),
    }


def is_review_bot(comment: Json | None) -> bool:
    """A review-bot thread: the author login names a bot (``...bot``, ``...[bot]``), or the Cursor account posted an
    automation finding."""
    if comment is None:
        return False
    author = (comment["authorLogin"] or "").lower()
    body = comment["body"].lower()
    return author.endswith(("bot", "[bot]")) or (
        author == "cursor"
        and any(
            token in body
            for token in ("cursor_automation_id", "agentic security review", "description start", "severity", "run_id:")
        )
    )


def pass_key(comment: Json | None) -> str | None:
    if comment is None:
        return None
    for pattern in (r"RUN_ID:\s*([a-zA-Z0-9_.:-]+)", r"CURSOR_AUTOMATION_ID:\s*([a-zA-Z0-9_.:-]+)"):
        match = re.search(pattern, comment["body"])
        if match and match.group(1):
            return match.group(1)
    return None


def _page_cursor(page: Json, label: str) -> str | None:
    has_next = key_of(page, "hasNextPage")
    if not isinstance(has_next, bool):
        missing(f"{label}.pageInfo.hasNextPage", has_next)
    cursor = optional_string(key_of(page, "endCursor"), f"{label}.pageInfo.endCursor")
    return cursor if has_next and cursor else None


def parse_review_thread_page(value: Any) -> Json:
    review_threads = record(at(value, ["data", "repository", "pullRequest", "reviewThreads"]), "reviewThreads")
    nodes = as_list(key_of(review_threads, "nodes"), "reviewThreads.nodes")
    threads = []
    for node in nodes:
        thread = record(node, "review thread")
        resolved = key_of(thread, "isResolved")
        if not isinstance(resolved, bool):
            missing("review thread.isResolved", resolved)
        comments = as_list(at(thread, ["comments", "nodes"]), "review thread.comments.nodes")
        threads.append(
            {
                "id": as_string(key_of(thread, "id"), "review thread.id"),
                "firstComment": None if not comments else parse_comment(comments[0]),
                "resolved": resolved,
            }
        )
    page = record(key_of(review_threads, "pageInfo"), "reviewThreads.pageInfo")
    has_next = key_of(page, "hasNextPage")
    if not isinstance(has_next, bool):
        missing("reviewThreads.pageInfo.hasNextPage", has_next)
    cursor = optional_string(key_of(page, "endCursor"), "reviewThreads.pageInfo.endCursor")
    return {"threads": threads, "endCursor": cursor if has_next and cursor else None}


def build_review_threads(threads: list[Json]) -> list[Json]:
    keys: set[str] = set()
    keyless = False
    for thread in threads:
        if not is_review_bot(thread["firstComment"]):
            continue
        key = pass_key(thread["firstComment"])
        if key is None:
            keyless = True
        else:
            keys.add(key)
    passes = len(keys) if keys else (1 if keyless else 0)
    return [
        {
            "id": thread["id"],
            "firstComment": thread["firstComment"],
            "isReviewBot": is_review_bot(thread["firstComment"]),
            "reviewBotPasses": passes,
        }
        for thread in threads
        if not thread["resolved"]
    ]


def parse_pull_request(value: Any, context: Json) -> Json:
    obj = record(value, "pull request")
    draft = key_of(obj, "isDraft")
    if not isinstance(draft, bool):
        missing("pull request.isDraft", draft)
    return {
        "context": context,
        "mergeable": enum_value(key_of(obj, "mergeable"), ("MERGEABLE", "CONFLICTING", "UNKNOWN"), "pull request.mergeable"),
        "mergeStateStatus": enum_value(key_of(obj, "mergeStateStatus"), MERGE_STATES, "pull request.mergeStateStatus"),
        "reviewDecision": review_decision(key_of(obj, "reviewDecision")),
        "headRefOid": optional_string(key_of(obj, "headRefOid"), "pull request.headRefOid"),
        "headRefName": as_string(key_of(obj, "headRefName"), "pull request.headRefName"),
        "baseRefName": as_string(key_of(obj, "baseRefName"), "pull request.baseRefName"),
        "state": enum_value(key_of(obj, "state"), ("OPEN", "CLOSED", "MERGED"), "pull request.state"),
        "mergedAt": optional_string(key_of(obj, "mergedAt"), "pull request.mergedAt"),
        "isDraft": draft,
    }


def graphql_args(query: str, context: Json) -> list[str]:
    return [
        "gh",
        "api",
        "graphql",
        "-f",
        f"query={query}",
        "-f",
        f"owner={context['owner']}",
        "-f",
        f"repo={context['repo']}",
        "-F",
        f"pr={context['number']}",
    ]


# ---------------------------------------------------------------------------------------------------------------------
# GitHub reader (gh CLI)
# ---------------------------------------------------------------------------------------------------------------------


class GhGitHubReader:
    """Reads GitHub through the gh CLI. ``runner`` runs one command and is replaceable for tests."""

    def __init__(self, runner: Callable[[list[str]], CommandResult] = run_command):
        self._run = runner

    def _run_json(self, argv: list[str]) -> Any:
        result = self._run(argv)
        if result.code != 0:
            raise WatcherQueryError(
                {
                    "kind": "command-exit",
                    "retryable": True,
                    "code": result.code,
                    "detail": first_line(result.stderr) or f"{' '.join(argv)} exited {result.code}",
                }
            )
        return parse_json(result.stdout, " ".join(argv))

    def origin_repo(self) -> Json | None:
        result = self._run(["git", "remote", "get-url", "origin"])
        return parse_remote(result.stdout) if result.code == 0 else None

    def current_pr(self, pr: int | None) -> Json:
        argv = ["gh", "pr", "view"]
        if pr is not None:
            argv.append(str(pr))
        argv += ["--json", "number,url"]
        obj = record(self._run_json(argv), "current PR")
        parsed = parse_pr_url(as_string(key_of(obj, "url"), "current PR.url"))
        number = pr if pr is not None else parse_pr_number(obj.get("number"), "current PR.number")
        return {**parsed, "number": number}

    def pull_request(self, context: Json) -> Json:
        return parse_pull_request(
            self._run_json(
                [
                    "gh",
                    "pr",
                    "view",
                    str(context["number"]),
                    "--repo",
                    f"{context['owner']}/{context['repo']}",
                    "--json",
                    "mergeable,mergeStateStatus,reviewDecision,headRefOid,headRefName,baseRefName,state,mergedAt,isDraft",
                ]
            ),
            context,
        )

    def open_pull_requests(self, repository: Json) -> list[Json]:
        value = self._run_json(
            [
                "gh",
                "pr",
                "list",
                "--repo",
                f"{repository['owner']}/{repository['repo']}",
                "--state",
                "open",
                "--limit",
                "300",
                "--json",
                "number,headRefName,baseRefName,isCrossRepository",
            ]
        )
        result = []
        for index, item in enumerate(as_list(value, "open PRs")):
            obj = record(item, f"open PRs[{index}]")
            cross = key_of(obj, "isCrossRepository")
            if not isinstance(cross, bool):
                missing(f"open PRs[{index}].isCrossRepository", cross)
            result.append(
                {
                    "isCrossRepository": cross,
                    "number": _list_pr_number(obj.get("number"), f"open PRs[{index}].number"),
                    "headRefName": as_string(key_of(obj, "headRefName"), f"open PRs[{index}].headRefName"),
                    "baseRefName": as_string(key_of(obj, "baseRefName"), f"open PRs[{index}].baseRefName"),
                }
            )
        return result

    def checks_fast_path(self, context: Json) -> Json:
        result = self._run(
            [
                "gh",
                "pr",
                "checks",
                str(context["number"]),
                "--repo",
                f"{context['owner']}/{context['repo']}",
                "--json",
                "name,state,description,link,workflow,bucket",
            ]
        )
        if result.code in (0, 1, 8) and result.stdout.strip():
            try:
                value = parse_json(result.stdout, "gh pr checks")
                if isinstance(value, list):
                    return {"kind": "checks", "checks": [parse_fast_check(item) for item in value]}
            except WatcherQueryError:
                pass
        return {"kind": "unusable", "exitCode": result.code, "stderr": result.stderr}

    def check_rollup_page(self, context: Json, after: str | None) -> Json:
        argv = graphql_args(PR_CHECK_ROLLUP_QUERY, context)
        if after is not None:
            argv += ["-f", f"after={after}"]
        value = self._run_json(argv)
        commits = as_list(at(value, ["data", "repository", "pullRequest", "commits", "nodes"]), "commits.nodes")
        if not commits:
            return {"checks": [], "endCursor": None}
        commit = record(at(commits[-1], ["commit"]), "commit")
        if commit.get("statusCheckRollup", _UNSET) is None:
            return {"checks": [], "endCursor": None}
        contexts = record(at(commit, ["statusCheckRollup", "contexts"]), "contexts")
        nodes = as_list(key_of(contexts, "nodes"), "contexts.nodes")
        checks = [check for check in (map_rollup_node(node) for node in nodes) if check is not None]
        page = record(key_of(contexts, "pageInfo"), "contexts.pageInfo")
        has_next = key_of(page, "hasNextPage")
        if not isinstance(has_next, bool):
            missing("contexts.pageInfo.hasNextPage", has_next)
        cursor = optional_string(key_of(page, "endCursor"), "contexts.pageInfo.endCursor")
        return {"checks": checks, "endCursor": cursor if has_next and cursor else None}

    def review_thread_page(self, context: Json, after: str | None) -> Json:
        argv = graphql_args(REVIEW_THREADS_QUERY, context)
        if after is not None:
            argv += ["-f", f"after={after}"]
        return parse_review_thread_page(self._run_json(argv))

    def commit_rollups(self, context: Json) -> list[Json]:
        value = self._run_json(graphql_args(PR_COMMIT_STATUS_QUERY, context))
        commits = as_list(at(value, ["data", "repository", "pullRequest", "commits", "nodes"]), "commits.nodes")
        result = []
        for index, item in enumerate(commits):
            commit = record(at(item, ["commit"]), f"commits[{index}].commit")
            rollup = key_of(commit, "statusCheckRollup")
            result.append(
                {
                    "oid": as_string(key_of(commit, "oid"), f"commits[{index}].oid"),
                    "state": None
                    if rollup is None
                    else nullable_enum(
                        at(rollup, ["state"]), ROLLUP_STATES, f"commits[{index}].statusCheckRollup.state"
                    ),
                }
            )
        return result


def _list_pr_number(value: Any, label: str) -> int:
    try:
        return parse_pr_number(value, label)
    except ValueError as error:
        raise WatcherQueryError(
            {"kind": "missing-key", "retryable": True, "detail": str(error), "rawValue": raw(value)}
        ) from error


def resolve_checks(reader: Any, context: Json) -> Json:
    fast = reader.checks_fast_path(context)
    direct = non_empty(fast["checks"]) if fast["kind"] == "checks" else None
    if direct is not None:
        return {"source": "gh-pr-checks", "checks": direct}
    checks: list[Json] = []
    after = None
    while True:
        page = reader.check_rollup_page(context, after)
        checks.extend(page["checks"])
        after = page["endCursor"]
        if after is None:
            break
    fallback = non_empty(checks)
    if fallback is not None:
        return {"source": "graphql-rollup", "checks": fallback}
    if fast["kind"] == "unusable":
        extra = f"; {first_line(fast['stderr'])}" if first_line(fast["stderr"]) else ""
        suffix = f"fast path exit={fast['exitCode']}; GraphQL rollup was empty{extra}"
    else:
        suffix = "fast path and GraphQL rollup were empty"
    raise ChecksUnavailable(f"could not read PR checks: {suffix}")


def resolve_review_threads(reader: Any, context: Json) -> list[Json]:
    threads: list[Json] = []
    after = None
    while True:
        page = reader.review_thread_page(context, after)
        threads.extend(page["threads"])
        after = page["endCursor"]
        if after is None:
            break
    return build_review_threads(threads)


def resolve_context(reader: Any, owner: str | None, repo: str | None, pr: int | None) -> Json:
    if pr is not None and owner is not None and repo is not None:
        return {"owner": owner, "repo": repo, "number": pr}
    if pr is not None:
        origin = reader.origin_repo()
        if origin is not None:
            return {
                "owner": owner if owner is not None else origin["owner"],
                "repo": repo if repo is not None else origin["repo"],
                "number": pr,
            }
    inferred = reader.current_pr(pr)
    return {
        "owner": owner if owner is not None else inferred["owner"],
        "repo": repo if repo is not None else inferred["repo"],
        "number": pr if pr is not None else inferred["number"],
    }


def order_stack(context: Json, open_prs: list[Json]) -> list[Json]:
    by_number = {pr["number"]: pr for pr in open_prs}
    # A base ref belongs to this repository. A fork head with the same name cannot be its parent, even when that name
    # is the default branch.
    by_head = {pr["headRefName"]: pr for pr in open_prs if not pr["isCrossRepository"]}
    children: dict[str, list[Json]] = {}
    for pr in open_prs:
        if pr["isCrossRepository"]:
            continue
        children.setdefault(pr["baseRefName"], []).append(pr)
    for values in children.values():
        values.sort(key=lambda item: item["number"])
    start = by_number.get(context["number"])
    if start is None:
        return [context]
    down: list[Json] = []
    current = start
    visited = {start["number"]}
    while current["baseRefName"] in by_head:
        parent = by_head[current["baseRefName"]]
        if parent["number"] in visited:
            break
        visited.add(parent["number"])
        down.append(parent)
        current = parent
    seen = {pr["number"] for pr in down} | {start["number"]}
    up: list[Json] = []

    def visit(parent: Json) -> None:
        if parent["isCrossRepository"]:
            return
        for child in children.get(parent["headRefName"], []):
            if child["isCrossRepository"]:
                continue
            if child["number"] in seen:
                continue
            seen.add(child["number"])
            up.append(child)
            visit(child)

    visit(start)
    ordered = [*reversed(down), start, *up]
    return [{**context, "number": pr["number"]} for pr in ordered] or [context]


def discover_stack(reader: Any, context: Json) -> list[Json]:
    return order_stack(context, reader.open_pull_requests(context))


# ---------------------------------------------------------------------------------------------------------------------
# Policy: snapshots, decisions, verdicts, polling
# ---------------------------------------------------------------------------------------------------------------------


def assess_github_merge(merge_state_status: str, head_rollup_state: str | None) -> Json:
    if merge_state_status == "BLOCKED":
        if head_rollup_state in ("ERROR", "FAILURE"):
            return {"kind": "refused", "mergeStateStatus": merge_state_status, "headRollupState": head_rollup_state}
        return {
            "kind": "allowed",
            "basis": "rollup",
            "mergeStateStatus": merge_state_status,
            "headRollupState": head_rollup_state,
        }
    return {
        "kind": "allowed",
        "basis": "merge-state",
        "mergeStateStatus": merge_state_status,
        "headRollupState": head_rollup_state,
    }


def _merge_assessment(reader: Any, facts: Json) -> Json:
    commits = reader.commit_rollups(facts["context"])
    head_rollup_state = None
    if facts["headRefOid"] is not None:
        head_rollup_state = next((c["state"] for c in commits if c["oid"] == facts["headRefOid"]), None)
    return {
        "hadPreviousPassingCi": any(c["oid"] != facts["headRefOid"] and c["state"] == "SUCCESS" for c in commits),
        "github": assess_github_merge(facts["mergeStateStatus"], head_rollup_state),
    }


def read_snapshot(reader: Any, context: Json, pending_history: str, allow_draft: bool) -> Json:
    facts = reader.pull_request(context)
    if facts["state"] == "MERGED" or facts["mergedAt"] is not None:
        return {"kind": "merged", "context": context, "facts": facts}
    if facts["state"] == "CLOSED":
        return {"kind": "closed", "context": context, "facts": facts}
    threads = resolve_review_threads(reader, context)
    checks = resolve_checks(reader, context)
    failed = non_empty([c for c in checks["checks"] if c["kind"] == "failed"])
    pending = non_empty([c for c in checks["checks"] if c["kind"] == "pending"])
    if failed is None and pending is not None and pending_history == "omit":
        ci: Json = {
            "kind": "ci-pending",
            "source": checks["source"],
            "all": checks["checks"],
            "failed": [],
            "pending": pending,
            "hadPreviousPassingCi": False,
        }
    else:
        merge = _merge_assessment(reader, facts)
        base = {"source": checks["source"], "all": checks["checks"], "hadPreviousPassingCi": merge["hadPreviousPassingCi"]}
        if failed is not None:
            ci = {**base, "kind": "ci-failing", "failed": failed, "pending": pending or [], "github": merge["github"]}
        elif merge["github"]["kind"] == "refused":
            ci = {
                **base,
                "kind": "ci-github-rejected",
                "failed": [],
                "pending": pending or [],
                "github": merge["github"],
            }
        elif pending is not None:
            ci = {**base, "kind": "ci-pending", "failed": [], "pending": pending}
        else:
            ci = {**base, "kind": "ci-clean", "failed": [], "pending": [], "github": merge["github"]}
    return {
        "kind": "open",
        "context": context,
        "facts": facts,
        "threads": threads,
        "ci": ci,
        "reviewAutomationRunning": any(
            c["kind"] == "pending" and any(token in c["name"].lower() for token in AUTOMATION_TOKENS)
            for c in checks["checks"]
        ),
    }


def _conflict_blocker(row: Json) -> Json | None:
    if row["kind"] == "open" and (
        row["facts"]["mergeable"] == "CONFLICTING"
        or row["facts"]["mergeStateStatus"] in ("DIRTY", "CONFLICTING")
    ):
        return {"kind": "merge-conflicts", "pr": row["context"], "facts": row["facts"]}
    return None


def _thread_blocker(row: Json) -> Json | None:
    if row["kind"] != "open":
        return None
    threads = non_empty(row["threads"])
    return None if threads is None else {"kind": "review-threads", "pr": row["context"], "threads": threads}


def _ci_blocker(row: Json) -> Json | None:
    if row["kind"] == "open" and row["ci"]["kind"] in ("ci-failing", "ci-github-rejected"):
        return {"kind": "failing-checks", "pr": row["context"], "ci": row["ci"]}
    return None


def _gate_reason(row: Json, allow_draft: bool) -> str | None:
    if row["kind"] == "merged":
        return None
    if row["kind"] == "closed":
        return "closed-without-merge"
    if row["facts"]["isDraft"] and not allow_draft:
        return "draft-pr"
    return "changes-requested" if row["facts"]["reviewDecision"] == "CHANGES_REQUESTED" else None


def _gate_blocker(row: Json, allow_draft: bool) -> Json | None:
    reason = _gate_reason(row, allow_draft)
    if reason is None or (reason == "draft-pr" and row["kind"] == "open" and row["ci"]["kind"] == "ci-pending"):
        return None
    return {"kind": "merge-gate", "pr": row["context"], "reason": reason}


def _ready_contribution(row: Json, allow_draft: bool) -> Json | None:
    if row["kind"] == "merged":
        return {"kind": "merged-pr", "context": row["context"], "mergedAt": row["facts"]["mergedAt"]}
    if (
        row["kind"] != "open"
        or row["ci"]["kind"] != "ci-clean"
        or len(row["threads"]) != 0
        or _conflict_blocker(row) is not None
        or _gate_reason(row, allow_draft) is not None
    ):
        return None
    decision = row["facts"]["reviewDecision"]
    if decision == "CHANGES_REQUESTED":
        return None
    return {
        "kind": "ready-pr",
        "context": row["context"],
        "proof": {
            "mergeability": "clear",
            "threads": [],
            "ci": row["ci"],
            "gate": {
                "state": "OPEN",
                "reviewDecision": decision,
                "draft": "draft-allowed" if row["facts"]["isDraft"] else "not-draft",
            },
        },
    }


def classify_pr(row: Json, allow_draft: bool = False) -> Json:
    for blocker in (
        _conflict_blocker(row),
        _thread_blocker(row),
        _ci_blocker(row),
        _gate_blocker(row, allow_draft),
    ):
        if blocker is not None:
            return {"kind": "blocker", "blocker": blocker}
    if row["kind"] == "open" and row["ci"]["kind"] == "ci-pending":
        return {"kind": "waiting", "frontier": row["context"], "pending": row["ci"]["pending"]}
    ready = _ready_contribution(row, allow_draft)
    if ready is None:
        raise RuntimeError("snapshot has no classified decision")
    return {"kind": "merged", "pr": ready} if ready["kind"] == "merged-pr" else {"kind": "ready", "pr": ready}


def select_tier_major_stack_decision(rows: list[Json], allow_draft: bool = False) -> Json:
    for tier in (_conflict_blocker, _thread_blocker, _ci_blocker):
        for row in rows:
            blocker = tier(row)
            if blocker is not None:
                return {"kind": "blocker", "blocker": blocker}
    for row in rows:
        blocker = _gate_blocker(row, allow_draft)
        if blocker is not None:
            return {"kind": "blocker", "blocker": blocker}
    for row in rows:
        if row["kind"] == "open" and row["ci"]["kind"] == "ci-pending":
            return {"kind": "waiting", "frontier": row["context"], "pending": row["ci"]["pending"]}
    prs = [c for c in (_ready_contribution(row, allow_draft) for row in rows) if c is not None]
    if not prs or len(prs) != len(rows):
        raise RuntimeError("stack has no classified decision")
    return {"kind": "clear", "prs": prs}


def query_backoff_seconds(interval: float, failures: int) -> float:
    return min(max(interval, 60) * 2 ** (failures - 1), 300)


class WatchClock:
    """Real clock: monotonic seconds, an ISO-8601 UTC stamp, and a blocking sleep. Tests pass a fake."""

    def now(self) -> float:
        return time.monotonic()

    def observed_at(self) -> str:
        return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)


@dataclass
class RunDependencies:
    reader: Any
    clock: Any
    emit: Callable[[Json], None]


def verdict_factory(clock: Any, mode: str) -> Callable[..., Json]:
    sequence = 0

    def stamp(payload: Json, override: str | None = None) -> Json:
        nonlocal sequence
        sequence += 1
        return {
            "schemaVersion": 1,
            "sequence": sequence,
            "observedAt": clock.observed_at(),
            "mode": override if override is not None else mode,
            **payload,
        }

    return stamp


_BLOCKER_EXIT = {"merge-conflicts": 2, "review-threads": 3, "failing-checks": 4, "merge-gate": 6}


def blocker_verdict(stamp: Callable[..., Json], blocker: Json) -> Json:
    return stamp({"kind": "BLOCKER", "terminal": True, "exitCode": _BLOCKER_EXIT[blocker["kind"]], "blocker": blocker})


def status_query_verdict(stamp: Callable[..., Json], failures: int, failure: Json) -> Json:
    return stamp(
        {
            "kind": "BLOCKER",
            "terminal": True,
            "exitCode": 7,
            "blocker": {"kind": "status-query", "failures": failures, "failure": failure},
        }
    )


def deadline_passed(started: float, options: PollingOptions, now: float) -> bool:
    return options.timeout > 0 and now - started >= options.timeout


def poll_until_terminal(
    deps: RunDependencies, options: PollingOptions, stamp: Callable[..., Json], step: Callable[[], Json]
) -> Json:
    """Run ``step`` until it returns a terminal verdict.

    A step returns {"kind": "terminal", "verdict"}, {"kind": "sleep", "seconds", "onDeadline"?} or {"kind": "continue"}.
    A WatcherQueryError is retried with backoff until --max-query-errors, then becomes the status-query blocker.
    """
    failures = 0
    started = deps.clock.now()

    def sleep(seconds: float) -> None:
        remaining = (
            max(0, options.timeout - (deps.clock.now() - started)) if options.timeout > 0 else seconds
        )
        deps.clock.sleep(min(seconds, remaining))

    while True:
        try:
            result = step()
            failures = 0
        except WatcherQueryError as error:
            failures += 1
            failure = error.failure
            if not failure["retryable"] or failures >= options.max_query_errors:
                return status_query_verdict(stamp, failures, failure)
            retry_in = query_backoff_seconds(options.interval, failures)
            deps.emit(
                stamp(
                    {
                        "kind": "RETRY",
                        "terminal": False,
                        "failure": failure,
                        "consecutiveFailures": failures,
                        "retryInSeconds": retry_in,
                    }
                )
            )
            if deadline_passed(started, options, deps.clock.now()):
                return stamp(
                    {
                        "kind": "TIMEOUT",
                        "terminal": True,
                        "exitCode": 5,
                        "reason": {"kind": "status-unavailable", "failure": failure},
                    }
                )
            sleep(retry_in)
            continue
        if result["kind"] == "terminal":
            return result["verdict"]
        if result["kind"] == "sleep":
            on_deadline = result.get("onDeadline")
            if on_deadline is not None and deadline_passed(started, options, deps.clock.now()):
                return on_deadline()
            sleep(result["seconds"])


def run_simple(
    deps: RunDependencies, contexts: list[Json], mode: str, status_only: bool, options: PollingOptions
) -> Json:
    stamp = verdict_factory(deps.clock, mode)

    def step() -> Json:
        rows = [
            read_snapshot(deps.reader, context, "include", options.allow_draft) for context in contexts
        ]
        complete = non_empty(rows)
        if complete is None:
            raise RuntimeError("watch context cannot be empty")
        if status_only:
            return {
                "kind": "terminal",
                "verdict": stamp(
                    {"kind": "STATUS", "terminal": True, "exitCode": 0, "reason": "status-only", "rows": complete}
                ),
            }
        if mode == "queued-stack":
            raise RuntimeError("queued-stack requires status-only in the simple runner")
        if mode == "stack":
            deps.emit(stamp({"kind": "STATUS", "terminal": False, "reason": "poll", "rows": complete}, mode))
        decision = (
            classify_pr(complete[0], options.allow_draft)
            if mode == "single"
            else select_tier_major_stack_decision(complete, options.allow_draft)
        )
        if decision["kind"] == "blocker":
            return {"kind": "terminal", "verdict": blocker_verdict(stamp, decision["blocker"])}
        if decision["kind"] in ("ready", "merged"):
            return {
                "kind": "terminal",
                "verdict": stamp(
                    {
                        "kind": "READY",
                        "terminal": True,
                        "exitCode": 0,
                        "scope": {"kind": "single", "pr": decision["pr"]},
                    },
                    mode,
                ),
            }
        if decision["kind"] == "clear":
            return {
                "kind": "terminal",
                "verdict": stamp(
                    {
                        "kind": "READY",
                        "terminal": True,
                        "exitCode": 0,
                        "scope": {"kind": "stack", "prs": decision["prs"]},
                    },
                    mode,
                ),
            }
        deps.emit(
            stamp(
                {
                    "kind": "WAITING",
                    "terminal": False,
                    "frontier": decision["frontier"],
                    "reason": {"kind": "pending-checks", "pending": decision["pending"]},
                }
            )
        )
        return {
            "kind": "sleep",
            "seconds": options.interval,
            "onDeadline": lambda: stamp(
                {
                    "kind": "TIMEOUT",
                    "terminal": True,
                    "exitCode": 5,
                    "reason": {"kind": "pending-checks", "pending": decision["pending"]},
                }
            ),
        }

    return poll_until_terminal(deps, options, stamp, step)


@dataclass(frozen=True)
class QueueState:
    queue: list[Json]
    snapshots: dict[int, Json] = field(default_factory=dict)
    work: Json | None = None
    next_sweep_at: float = 0
    frontier: Json | None = None
    last_wait_key: str | None = None
    started_at: float = 0


def create_queue_state(queue: list[Json], now: float) -> QueueState:
    return QueueState(
        queue=queue,
        snapshots={},
        work={"kind": "whole-stack-sweep", "remaining": queue},
        next_sweep_at=now,
        frontier=None,
        last_wait_key=None,
        started_at=now,
    )


def _ordered_rows(state: QueueState) -> list[Json]:
    return [state.snapshots[c["number"]] for c in state.queue if c["number"] in state.snapshots]


def _active_rows(state: QueueState) -> list[Json]:
    return [row for row in _ordered_rows(state) if row["kind"] != "merged"]


def plan_queue(state: QueueState, now: float) -> QueueState:
    if state.work is not None:
        return state
    if len(state.snapshots) == 0 or now >= state.next_sweep_at:
        remaining = non_empty(
            [c for c in state.queue if (state.snapshots.get(c["number"]) or {}).get("kind") != "merged"]
        )
        if remaining is not None:
            return replace(state, work={"kind": "whole-stack-sweep", "remaining": remaining})
    active = _active_rows(state)
    if not active:
        return state
    return replace(state, work={"kind": "frontier-poll", "frontier": active[0]["context"]})


def apply_queue_snapshot(state: QueueState, snapshot: Json, now: float, options: PollingOptions) -> Json:
    """Returns {"state": QueueState, "completedSweepRows": list | None}."""
    if state.work is None:
        raise RuntimeError("queue has no read in flight")
    snapshots = dict(state.snapshots)
    snapshots[snapshot["context"]["number"]] = snapshot
    if state.work["kind"] == "frontier-poll":
        return {"state": replace(state, snapshots=snapshots, work=None), "completedSweepRows": None}
    head, *tail = state.work["remaining"]
    if head["number"] != snapshot["context"]["number"]:
        raise RuntimeError("snapshot does not match sweep head")
    remaining = non_empty(tail)
    if remaining is not None:
        return {
            "state": replace(state, snapshots=snapshots, work={"kind": "whole-stack-sweep", "remaining": remaining}),
            "completedSweepRows": None,
        }
    rows = non_empty([snapshots[c["number"]] for c in state.queue if c["number"] in snapshots])
    if rows is None or len(rows) != len(state.queue):
        raise RuntimeError("sweep completed without every snapshot")
    return {
        "state": replace(state, snapshots=snapshots, work=None, next_sweep_at=now + options.sweep_interval),
        "completedSweepRows": rows,
    }


def evaluate_queue(state: QueueState, now: float, options: PollingOptions) -> Json:
    active = _active_rows(state)
    if not active:
        merged = non_empty(
            [
                {"kind": "merged-pr", "context": row["context"], "mergedAt": row["facts"]["mergedAt"]}
                for row in _ordered_rows(state)
                if row["kind"] == "merged"
            ]
        )
        if merged is None:
            raise RuntimeError("empty queue cannot complete")
        return {"kind": "complete", "state": state, "merged": merged}
    decision = select_tier_major_stack_decision(active, options.allow_draft)
    if decision["kind"] == "blocker":
        return {"kind": "blocker", "state": state, "blocker": decision["blocker"]}
    frontier = active[0]["context"]
    if state.frontier is not None and state.frontier["number"] != frontier["number"]:
        return {
            "kind": "advance",
            "state": replace(state, frontier=frontier, last_wait_key=None),
            "merged": state.frontier,
            "frontier": frontier,
            "remaining": len(active),
        }
    if deadline_passed(state.started_at, options, now):
        return {
            "kind": "timeout",
            "state": replace(state, frontier=frontier),
            "frontier": frontier,
            "unmergedCount": len(active),
        }
    row = active[0]
    pending = row["ci"]["pending"] if row["kind"] == "open" and row["ci"]["kind"] == "ci-pending" else None
    if pending is None:
        reason: Json = {"kind": "merge-queue", "unmergedCount": len(active)}
        key = f"queue:{frontier['number']}:{reason['unmergedCount']}"
    else:
        reason = {"kind": "pending-checks", "pending": pending}
        key = f"pending:{frontier['number']}:{len(pending)}"
    return {
        "kind": "waiting",
        "state": replace(state, frontier=frontier, last_wait_key=key),
        "frontier": frontier,
        "reason": reason,
        "emit": state.last_wait_key != key,
    }


def run_queued(deps: RunDependencies, contexts: list[Json], options: PollingOptions) -> Json:
    state = create_queue_state(contexts, deps.clock.now())
    stamp = verdict_factory(deps.clock, "queued-stack")
    deps.emit(stamp({"kind": "QUEUE", "terminal": False, "queue": contexts}))

    def step() -> Json:
        nonlocal state
        state = plan_queue(state, deps.clock.now())
        if state.work is None:
            complete = evaluate_queue(state, deps.clock.now(), options)
            if complete["kind"] != "complete":
                raise RuntimeError("queue has no work while active")
            return {
                "kind": "terminal",
                "verdict": stamp(
                    {
                        "kind": "COMPLETE",
                        "terminal": True,
                        "exitCode": 0,
                        "queue": state.queue,
                        "merged": complete["merged"],
                    }
                ),
            }
        context = (
            state.work["remaining"][0] if state.work["kind"] == "whole-stack-sweep" else state.work["frontier"]
        )
        snapshot = read_snapshot(deps.reader, context, "omit", options.allow_draft)
        applied = apply_queue_snapshot(state, snapshot, deps.clock.now(), options)
        state = applied["state"]
        if applied["completedSweepRows"] is not None:
            deps.emit(
                stamp(
                    {
                        "kind": "STATUS",
                        "terminal": False,
                        "reason": "whole-stack-sweep",
                        "rows": applied["completedSweepRows"],
                    }
                )
            )
        if state.work is not None:
            return {"kind": "continue"}
        evaluation = evaluate_queue(state, deps.clock.now(), options)
        state = evaluation["state"]
        kind = evaluation["kind"]
        if kind == "complete":
            return {
                "kind": "terminal",
                "verdict": stamp(
                    {
                        "kind": "COMPLETE",
                        "terminal": True,
                        "exitCode": 0,
                        "queue": state.queue,
                        "merged": evaluation["merged"],
                    }
                ),
            }
        if kind == "blocker":
            return {"kind": "terminal", "verdict": blocker_verdict(stamp, evaluation["blocker"])}
        if kind == "advance":
            deps.emit(
                stamp(
                    {
                        "kind": "ADVANCE",
                        "terminal": False,
                        "merged": evaluation["merged"],
                        "frontier": evaluation["frontier"],
                        "remaining": evaluation["remaining"],
                    }
                )
            )
            return {"kind": "continue"}
        if kind == "timeout":
            return {
                "kind": "terminal",
                "verdict": stamp(
                    {
                        "kind": "TIMEOUT",
                        "terminal": True,
                        "exitCode": 5,
                        "reason": {
                            "kind": "queued-stack",
                            "frontier": evaluation["frontier"],
                            "unmergedCount": evaluation["unmergedCount"],
                        },
                    }
                ),
            }
        if kind == "waiting":
            if evaluation["emit"]:
                deps.emit(
                    stamp(
                        {
                            "kind": "WAITING",
                            "terminal": False,
                            "frontier": evaluation["frontier"],
                            "reason": evaluation["reason"],
                        }
                    )
                )
            return {"kind": "sleep", "seconds": options.interval}
        raise RuntimeError(f"unknown queue evaluation {kind}")

    return poll_until_terminal(deps, options, stamp, step)


# ---------------------------------------------------------------------------------------------------------------------
# Rendering
# ---------------------------------------------------------------------------------------------------------------------


def render_json(verdict: Json) -> str:
    return json.dumps(verdict, separators=(",", ":"), ensure_ascii=False) + "\n"


def _ci_cell(row: Json) -> str:
    if row["kind"] != "open":
        return "—"
    ci = row["ci"]
    was = ", was ✅" if ci["hadPreviousPassingCi"] else ""
    kind = ci["kind"]
    if kind == "ci-clean":
        return "✅"
    if kind == "ci-pending":
        return f"⏳ {len(ci['pending'])} pending{was}"
    if kind == "ci-failing":
        pending = f", {len(ci['pending'])} pending" if ci["pending"] else ""
        return f"❌ {len(ci['failed'])} failed{pending}{was}"
    if kind == "ci-github-rejected":
        return f"❌ GitHub reports failing checks{was}"
    raise RuntimeError(f"unknown ci kind {kind}")


def _review_cell(row: Json) -> str:
    if row["kind"] != "open":
        return "—"
    open_count = len(row["threads"])
    if row["reviewAutomationRunning"]:
        return f"\U0001f916 running, {open_count} open" if open_count else "\U0001f916 running"
    return f"\U0001f4dd {open_count} open" if open_count else "✅"


def _merge_cell(row: Json) -> str:
    if row["kind"] == "merged":
        return "✅ merged"
    if row["kind"] == "closed":
        return "❌ closed"
    if row["facts"]["isDraft"]:
        return "⏸ draft"
    if row["facts"]["reviewDecision"] == "CHANGES_REQUESTED":
        return "⚠️ changes requested"
    if row["facts"]["mergeable"] == "CONFLICTING" or row["facts"]["mergeStateStatus"] in ("DIRTY", "CONFLICTING"):
        return "⚠️ conflict"
    return "✅"


def render_status_table(rows: list[Json]) -> str:
    lines = ["| PR | CI | Review | Merge |", "| --- | --- | --- | --- |"]
    for row in rows:
        c = row["context"]
        url = f"https://github.com/{c['owner']}/{c['repo']}/pull/{c['number']}"
        lines.append(f"| [#{c['number']}]({url}) | {_ci_cell(row)} | {_review_cell(row)} | {_merge_cell(row)} |")
    return "\n".join(lines) + "\n"


def sanitize_text(value: str) -> str:
    """Strip ANSI escape sequences and control characters from text that came from GitHub before printing it."""
    return re.sub(r"[\x00-\x1f\x7f-\x9f]", "", re.sub(r"\x1b\[[0-9;]*[a-zA-Z]", "", value))


def _thread_line(thread: Json) -> str:
    comment = thread["firstComment"]
    path = sanitize_text(comment["path"]) if comment and comment["path"] else "None"
    author = sanitize_text(comment["authorLogin"]) if comment and comment["authorLogin"] else "None"
    body_line = re.split(r"\r?\n", comment["body"] if comment else "", maxsplit=1)[0]
    body = sanitize_text(body_line)[:180]
    line = comment["line"] if comment and comment["line"] is not None else "None"
    return " ".join(
        [
            str(thread["id"]),
            path,
            str(line),
            author,
            f"isReviewBot={js(thread['isReviewBot'])}",
            f"reviewBotPasses={thread['reviewBotPasses']}",
            body,
        ]
    )


def _render_blocker(blocker: Json) -> str:
    kind = blocker["kind"]
    if kind == "merge-conflicts":
        return "\n".join(
            [
                "BLOCKER: merge-conflicts",
                f"pr={blocker['pr']['number']}",
                f"mergeable={blocker['facts']['mergeable']}",
                f"mergeStateStatus={blocker['facts']['mergeStateStatus']}",
                "action=resolve merge conflicts before waiting for CI",
            ]
        )
    if kind == "review-threads":
        return "\n".join(
            [
                "BLOCKER: review-threads",
                f"pr={blocker['pr']['number']}",
                f"unresolved={len(blocker['threads'])}",
                *[_thread_line(t) for t in blocker["threads"]],
            ]
        )
    if kind == "failing-checks":
        ci = blocker["ci"]
        failed = ci["failed"] if ci["kind"] == "ci-failing" else []
        details = [f"{c['name']} {c['reportedState']} {c['description']} {c['link']}" for c in failed]
        if ci["kind"] == "ci-github-rejected":
            details.append(f"mergeStateStatus={ci['github']['mergeStateStatus']}")
            details.append(f"headRollupState={ci['github']['headRollupState']}")
        return "\n".join(["BLOCKER: failing-checks", f"pr={blocker['pr']['number']}", f"failed={len(failed)}", *details])
    if kind == "merge-gate":
        reason = blocker["reason"]
        if reason == "closed-without-merge":
            action = "restore or remove the closed PR from the queued stack"
        elif reason == "draft-pr":
            action = "mark the PR ready for review before waiting for the merge queue"
        else:
            action = "resolve the changes-requested review before waiting for the merge queue"
        return "\n".join([f"BLOCKER: {reason}", f"pr={blocker['pr']['number']}", f"action={action}"])
    if kind == "status-query":
        return "\n".join(
            [
                "BLOCKER: status-query",
                f"failures={blocker['failures']}",
                f"detail={blocker['failure']['detail']}",
                "action=verify current PR context, GitHub authentication, and API availability, then rearm",
            ]
        )
    raise RuntimeError(f"unknown blocker {kind}")


def _plural(count: int, noun: str) -> str:
    return f"{count} {noun}{'' if count == 1 else 's'}"


def render_pretty(verdict: Json) -> str:
    kind = verdict["kind"]
    if kind == "QUEUE":
        queue = verdict["queue"]
        return f"QUEUE: captured {_plural(len(queue), 'PR')} bottom-to-top: {','.join('#' + str(p['number']) for p in queue)}\n"
    if kind == "STATUS":
        return render_status_table(verdict["rows"])
    if kind == "WAITING":
        reason = verdict["reason"]
        frontier = verdict["frontier"]["number"]
        if reason["kind"] == "pending-checks":
            return f"WAITING: frontier=#{frontier}; {_plural(len(reason['pending']), 'check')} pending\n"
        return (
            f"WAITING: frontier=#{frontier} is blocker-free; waiting for merge queue "
            f"({_plural(reason['unmergedCount'], 'PR')} unmerged)\n"
        )
    if kind == "ADVANCE":
        return (
            f"ADVANCE: merged #{verdict['merged']['number']}; next=#{verdict['frontier']['number']}; "
            f"remaining={verdict['remaining']}\n"
        )
    if kind == "RETRY":
        return (
            f"RETRY: GitHub status query failed; retrying in {verdict['retryInSeconds']}s\n"
            f"detail={verdict['failure']['detail']}\n"
        )
    if kind == "BLOCKER":
        return f"{_render_blocker(verdict['blocker'])}\n"
    if kind == "READY":
        scope = verdict["scope"]
        detail = ""
        if scope["kind"] == "single" and scope["pr"]["kind"] == "ready-pr":
            proof = scope["pr"]["proof"]
            draft_allowed = proof["gate"]["draft"] == "draft-allowed"
            detail = (
                f"\nmergeStateStatus={proof['ci']['github']['mergeStateStatus']}"
                f"\nreviewDecision={js(proof['gate']['reviewDecision'])}"
                f"\nisDraft={js(draft_allowed)}"
                + ("\nnote=draft allowed (--allow-draft); leave draft — do not mark ready" if draft_allowed else "")
            )
        return f"READY: no merge conflicts, no unresolved review threads, no failing or pending checks{detail}\n"
    if kind == "COMPLETE":
        return f"COMPLETE: queued stack merged ({_plural(len(verdict['queue']), 'PR')})\n"
    if kind == "TIMEOUT":
        reason = verdict["reason"]
        if reason["kind"] == "pending-checks":
            return "TIMEOUT: checks still pending\n"
        if reason["kind"] == "status-unavailable":
            return "TIMEOUT: GitHub status remained unavailable\n"
        return (
            f"TIMEOUT: queued stack still has {_plural(reason['unmergedCount'], 'PR')} unmerged; "
            f"frontier=#{reason['frontier']['number']}\n"
        )
    raise RuntimeError(f"unknown verdict {kind}")


# ---------------------------------------------------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class CliOptions:
    owner: str | None
    repo: str | None
    pr: int | None
    mode: str
    stack_prs: list[int]
    status_only: bool
    pretty: bool
    polling: PollingOptions


@dataclass
class CliRuntime:
    reader: Any
    clock: Any
    stdout: Callable[[str], None]
    stderr: Callable[[str], None]


class UsageError(Exception):
    pass


class HelpShown(Exception):
    pass


def _number(value: float) -> int | float:
    return int(value) if float(value).is_integer() else value


def positive_number(value: str) -> int | float:
    try:
        parsed = float(value)
    except ValueError:
        raise argparse.ArgumentTypeError("must be greater than zero") from None
    if not math.isfinite(parsed) or parsed <= 0:
        raise argparse.ArgumentTypeError("must be greater than zero")
    return _number(parsed)


def non_negative_number(value: str) -> int | float:
    try:
        parsed = float(value)
    except ValueError:
        raise argparse.ArgumentTypeError("must be zero or greater") from None
    if not math.isfinite(parsed) or parsed < 0:
        raise argparse.ArgumentTypeError("must be zero or greater")
    return _number(parsed)


def positive_integer(value: str) -> int:
    try:
        parsed = float(value)
    except ValueError:
        raise argparse.ArgumentTypeError("must be a positive integer") from None
    if not math.isfinite(parsed) or not parsed.is_integer() or parsed <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return int(parsed)


def pr_number(value: str) -> int:
    text = value[1:] if value.startswith("#") else value
    if not re.fullmatch(r"[0-9]+", text) or int(text) <= 0:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return int(text)


def stack_pr_list(value: str) -> list[int]:
    numbers = [pr_number(part.strip()) for part in value.split(",")]
    if len(set(numbers)) != len(numbers):
        raise argparse.ArgumentTypeError("contains a duplicate PR")
    return numbers


class _Parser(argparse.ArgumentParser):
    def __init__(self, io: Any, **kwargs: Any):
        super().__init__(**kwargs)
        self._io = io

    def print_help(self, file: Any = None) -> None:
        self._io.stdout(self.format_help())

    def error(self, message: str) -> None:  # type: ignore[override]
        self._io.stderr(f"{self.prog}: error: {message}\n")
        raise UsageError(message)

    def exit(self, status: int = 0, message: str | None = None) -> None:  # type: ignore[override]
        if status == 0:
            raise HelpShown()
        raise UsageError(message or "")


def build_parser(io: Any) -> argparse.ArgumentParser:
    parser = _Parser(
        io,
        prog="watch-pr",
        allow_abbrev=False,
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description=(
            "Watch one pull request, a connected stack, or an immutable queued stack.\n"
            "JSON (NDJSON while polling) is the default; --pretty renders human text."
        ),
        epilog=(
            "exit codes: 0 ready/complete/status, 2 merge conflicts, 3 review threads, 4 failing checks, 5 timeout,\n"
            "6 merge gate (closed, draft, changes requested), 7 status query kept failing, 64 usage error"
        ),
    )
    parser.add_argument("--owner", metavar="OWNER", help="GitHub repository owner")
    parser.add_argument("--repo", metavar="REPO", help="GitHub repository name")
    parser.add_argument("--pr", metavar="NUMBER", type=pr_number, help="pull request number")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--stack", action="store_true", help="watch the connected open stack")
    modes.add_argument(
        "--queued-stack", dest="queued_stack", action="store_true", help="watch the captured stack until all PRs merge"
    )
    parser.add_argument(
        "--stack-prs", dest="stack_prs", metavar="N,...", type=stack_pr_list, help="frozen bottom-to-top queue (queued mode only)"
    )
    parser.add_argument("--interval", metavar="SECONDS", type=positive_number, default=60, help="poll interval")
    parser.add_argument(
        "--sweep-interval",
        dest="sweep_interval",
        metavar="SECONDS",
        type=positive_number,
        default=300,
        help="whole-stack sweep interval",
    )
    parser.add_argument(
        "--timeout", metavar="SECONDS", type=non_negative_number, default=0, help="deadline; 0 disables it"
    )
    parser.add_argument(
        "--max-query-errors",
        dest="max_query_errors",
        metavar="COUNT",
        type=positive_integer,
        default=5,
        help="consecutive query-error budget",
    )
    parser.add_argument(
        "--status-only", dest="status_only", action="store_true", help="print one status table and exit 0"
    )
    parser.add_argument(
        "--allow-draft", dest="allow_draft", action="store_true", help="do not treat a draft as a merge gate"
    )
    parser.add_argument("--pretty", action="store_true", help="render human text instead of JSON")
    return parser


def parse_args(argv: list[str], io: Any) -> CliOptions:
    """Parse the command line. Raises UsageError (message already written to io.stderr) or HelpShown."""
    parser = build_parser(io)
    raw_options = parser.parse_args(argv)
    if raw_options.stack_prs is not None and not raw_options.queued_stack:
        parser.error("--stack-prs requires --queued-stack")
    return CliOptions(
        owner=raw_options.owner,
        repo=raw_options.repo,
        pr=raw_options.pr,
        mode="queued-stack" if raw_options.queued_stack else "stack" if raw_options.stack else "single",
        stack_prs=raw_options.stack_prs or [],
        status_only=raw_options.status_only,
        pretty=raw_options.pretty,
        polling=PollingOptions(
            interval=raw_options.interval,
            sweep_interval=raw_options.sweep_interval,
            timeout=raw_options.timeout,
            max_query_errors=raw_options.max_query_errors,
            allow_draft=raw_options.allow_draft,
        ),
    )


def real_runtime() -> CliRuntime:
    def write(stream: Any) -> Callable[[str], None]:
        def emit(value: str) -> None:
            stream.write(value)
            stream.flush()

        return emit

    return CliRuntime(reader=GhGitHubReader(), clock=WatchClock(), stdout=write(sys.stdout), stderr=write(sys.stderr))


def main(argv: list[str], runtime: CliRuntime | None = None) -> int:
    runtime = runtime or real_runtime()
    try:
        options = parse_args(argv, runtime)
    except HelpShown:
        return 0
    except UsageError:
        return EX_USAGE
    render = render_pretty if options.pretty else render_json

    def emit(verdict: Json) -> None:
        runtime.stdout(render(verdict))

    try:
        seed = resolve_context(
            runtime.reader,
            options.owner,
            options.repo,
            options.pr if options.pr is not None else (options.stack_prs[0] if options.stack_prs else None),
        )
        if options.stack_prs:
            contexts = [{**seed, "number": number} for number in options.stack_prs]
        elif options.mode == "single":
            contexts = [seed]
        else:
            contexts = discover_stack(runtime.reader, seed)
    except WatcherQueryError as error:
        verdict = status_query_verdict(verdict_factory(runtime.clock, options.mode), 1, error.failure)
        runtime.stdout(render(verdict))
        return verdict["exitCode"]
    deps = RunDependencies(reader=runtime.reader, clock=runtime.clock, emit=emit)
    if options.mode == "queued-stack" and not options.status_only:
        verdict = run_queued(deps, contexts, options.polling)
    else:
        verdict = run_simple(deps, contexts, options.mode, options.status_only, options.polling)
    runtime.stdout(render(verdict))
    return verdict["exitCode"]


def cli() -> int:
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", newline="\n")
    try:
        return main(sys.argv[1:])
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(cli())
