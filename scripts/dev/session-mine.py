"""Mine this project's own agent sessions for repeated work and repeated corrections (local, read-only).

    python scripts/dev/session-mine.py [--days 30] [--json]
    python scripts/dev/session-mine.py --usage [rollout.jsonl] [--turns 5]

Reads only sessions whose working directory is this project (Claude Code: ~/.claude/projects/<project-slug>/;
Codex: ~/.codex/sessions/**, kept when the session's cwd is this project), from the last N days. Reports:

* repeated requests: similar user requests seen in at least ``session_min_occurrences`` sessions;
* repeated procedures: the same run of at least ``session_min_steps`` tool steps in that many sessions;
* repeated corrections: the user correcting the agent the same way more than once (preference / rule candidates).

Nothing leaves the machine; nothing is written except ``.kh/tmp/session-mining.json``. Excerpts are short and
secrets are masked. Thresholds come from ``scripts/lint/lint.json`` -> ``skill_mining``. Standard library only.
"""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import re
import shlex
import sys
import tempfile
import time
from collections import defaultdict

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
DEFAULTS = {"session_min_steps": 5, "session_min_occurrences": 3}
CORRECTION = re.compile(r"^\s*(不对|不是|不要|别再|别|又|还是不|我说的是|我的意思是|应该是|你又|错了|为什么又|说过|不用|no[,， ]|don't|stop )",
                        re.I)
SECRET = [re.compile(r"((?:密码|口令|password|passwd|pwd|token|secret|api[_-]?key|密钥)\s*[:：=是]?\s*)\S+", re.I),
          re.compile(r"\b(?=[A-Za-z0-9_\-]*\d)(?=[A-Za-z0-9_\-]*[A-Za-z])[A-Za-z0-9_\-]{20,}\b")]
NOISE = ("<system-reminder", "<command-", "<local-command", "<environment_context", "<user_instructions",
         "<task-notification", "<subagent", "<INSTRUCTIONS", "# AGENTS.md instructions", "# Files pasted",
         "Caveat:", "[Request interrupted", "This session is being continued", "Background (from")
MAX_USER_TEXT = 600  # longer user messages are pasted documents or briefs, not requests
# orchestration and bookkeeping tools: not steps of the user's procedure
IGNORE_TOOLS = {"wait", "send_message", "list_agents", "spawn_agent", "close_agent", "update_plan", "TodoWrite",
                "TaskStop", "TaskOutput", "ToolSearch", "SendMessage", "Agent", "Task", "Monitor", "ScheduleWakeup"}
SHELL_WORDS = ("git", "svn", "mvn", "mvnw", "gradle", "gradlew", "npm", "pnpm", "yarn", "npx", "node", "python", "py",
               "pip", "java", "javac", "curl", "docker", "kubectl", "ssh", "scp", "rg", "grep", "pwsh", "powershell",
               "go", "cargo", "dotnet", "make", "uv", "pytest", "vitest", "jest", "tsc", "eslint", "adb")
SHELL_IN_CODE = re.compile(r"[\"'`](?:\s*cd [^\"'`&;]+&&\s*)?((?:" + "|".join(SHELL_WORDS) + r")(?:\.exe|\.cmd)?\s[^\"'`]{0,120})")


def settings(root: str = ROOT) -> dict:
    try:
        with open(os.path.join(root, "scripts", "lint", "lint.json"), encoding="utf-8") as handle:
            return {**DEFAULTS, **(json.load(handle).get("skill_mining") or {})}
    except (OSError, ValueError):
        return dict(DEFAULTS)


def mask(text: str) -> str:
    text = SECRET[0].sub(lambda m: m.group(1) + "***", text)
    return SECRET[1].sub("***", text)


def excerpt(text: str, width: int = 80) -> str:
    text = " ".join(mask(text).split())
    return text if len(text) <= width else text[:width] + "..."


def _same_dir(a: str, b: str) -> bool:
    return os.path.normcase(os.path.normpath(a or "")) == os.path.normcase(os.path.normpath(b))


SHELLS = {"pwsh", "powershell", "bash", "sh", "cmd", "zsh"}
SHELL_ANYWHERE = re.compile(r"(?:^|[\s\"'`;&|(])((?:" + "|".join(SHELL_WORDS) + r")(?:\.exe|\.cmd)?\s[^\"'`;&|]{0,120})")
# looking around is not a procedure: reads, searches, status
GENERIC = re.compile(r"^(rg|grep|ls|cat|head|tail|sed|awk|find|echo|cd|dir|type|Get-\w+|Select-\w+|Read( .*)?|Grep|Glob|"
                     r"git (status|diff|log|show|branch|rev-parse|ls-files|blame)|WebFetch|WebSearch|view_image)$", re.I)


def _command_sig(command: str) -> str:
    """'mvn -q -pl app test' -> 'mvn test'; 'python scripts/x.py --a' -> 'python x.py'; keeps the shape, drops values.
    A shell wrapper (pwsh -Command "...") is replaced by the first real command inside it."""
    head = os.path.basename(command.strip().split(" ", 1)[0]).lower().removesuffix(".exe")
    if head in SHELLS:
        inner = SHELL_ANYWHERE.findall(command.strip()[len(head):])
        return _command_sig(inner[0]) if inner else ""
    segments = [s.strip() for s in re.split(r"&&|\|\||;|\|", command.strip()) if s.strip()]
    setup = re.compile(r"^(cd|pushd|set|export|Set-Location|\$env:|source)\b", re.I)
    first = next((s for s in segments if not setup.match(s)), "")
    try:
        parts = shlex.split(first, posix=True)
    except ValueError:
        parts = first.split()
    words = [os.path.basename(p) for p in parts if p and not p.startswith("-") and "=" not in p]
    if not words:
        return ""
    head = words[0]
    rest = [w for w in words[1:] if re.match(r"^[\w.\-]+$", w) and not re.match(r"^\d", w)]
    return f"{head} {rest[0]}" if rest else head


def _tool_sigs(name: str, args) -> list[str]:
    """Steps for one tool call. Codex 'exec' runs a script whose shell commands are quoted inside it."""
    if name in IGNORE_TOOLS or name.startswith(("mcp__ccd_", "mcp__claude-artifacts__")):
        return []
    if isinstance(args, str) and not args.lstrip().startswith("{"):
        found = [_command_sig(m) for m in SHELL_IN_CODE.findall(args)]
        if found or name == "exec":
            return [s for s in found if s]
    name = name.split("__")[-1] if name.startswith("mcp__") else name  # mcp__Claude_Browser__find -> find
    sig = _tool_sig(name, args)
    return [sig] if sig else []


def _tool_sig(name: str, args) -> str:
    if isinstance(args, str):
        try:
            args = json.loads(args)
        except ValueError:
            args = {"command": args}
    args = args if isinstance(args, dict) else {}
    command = args.get("command") or args.get("cmd")
    if isinstance(command, list):
        command = " ".join(map(str, command))
    if isinstance(command, str) and command.strip():
        return _command_sig(command)
    target = args.get("file_path") or args.get("path") or ""
    suffix = os.path.splitext(target)[1] if isinstance(target, str) else ""
    return f"{name}{(' ' + suffix) if suffix else ''}"


def _texts(content) -> list[str]:
    if isinstance(content, str):
        return [content]
    out = []
    for item in content or []:
        if isinstance(item, dict) and item.get("type") in ("text", "input_text") and isinstance(item.get("text"), str):
            out.append(item["text"])
    return out


def _user_text(text: str) -> str | None:
    text = text.strip()
    if not text or text.startswith(NOISE) or len(text) > MAX_USER_TEXT:
        return None
    return text


def claude_sessions(home: str, root: str, since: float) -> list[dict]:
    slug = re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(root))
    sessions = []
    for path in glob.glob(os.path.join(home, ".claude", "projects", slug, "*.jsonl")):
        if os.path.getmtime(path) < since:
            continue
        users, steps = [], []
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                message = row.get("message") or {}
                if row.get("type") == "user" and not row.get("isMeta") and not row.get("isSidechain"):
                    users += [(t, row.get("timestamp", "")) for t in map(_user_text, _texts(message.get("content"))) if t]
                elif row.get("type") == "assistant":
                    for item in message.get("content") or []:
                        if isinstance(item, dict) and item.get("type") == "tool_use":
                            steps += _tool_sigs(item.get("name", "?"), item.get("input"))
        sessions.append({"id": os.path.basename(path)[:8], "tool": "claude", "users": users, "steps": steps})
    return sessions


def codex_sessions(home: str, root: str, since: float) -> list[dict]:
    sessions = []
    for path in glob.glob(os.path.join(home, ".codex", "sessions", "**", "*.jsonl"), recursive=True):
        if os.path.getmtime(path) < since:
            continue
        users, steps, cwd, child = [], [], None, False
        with open(path, encoding="utf-8", errors="replace") as handle:
            for line in handle:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                payload = row.get("payload") or {}
                if row.get("type") == "session_meta" and cwd is None:
                    cwd = payload.get("cwd")
                    # a child or forked session starts with copies of its parent's messages and a brief, not the user's words
                    child = bool(payload.get("forked_from_id") or payload.get("parent_thread_id"))
                    if not _same_dir(cwd, root):
                        break
                kind = payload.get("type")
                if kind == "message" and payload.get("role") == "user":
                    users += [(t, row.get("timestamp", "")) for t in map(_user_text, _texts(payload.get("content"))) if t]
                elif kind in ("function_call", "custom_tool_call"):
                    steps += _tool_sigs(payload.get("name", "?"), payload.get("arguments", payload.get("input")))
        if _same_dir(cwd, root):
            users = [] if child else users
            sessions.append({"id": os.path.basename(path)[-14:-6], "tool": "codex", "users": users, "steps": steps})
    return sessions


USAGE_FIELDS = ("input_tokens", "cached_input_tokens", "cache_write_input_tokens",
                "output_tokens", "reasoning_output_tokens")


def _project_rollout(path: str, root: str) -> bool:
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            row = json.loads(line)
            if row.get("type") == "session_meta":
                meta = row["payload"]
                return _same_dir(str(meta.get("cwd") or "").removeprefix("\\\\?\\"), root.removeprefix("\\\\?\\")) and not (
                    meta.get("forked_from_id") or meta.get("parent_thread_id"))
            break
    return False


def _latest_rollout(home: str, root: str, since: float) -> str:
    paths = glob.glob(os.path.join(home, ".codex", "sessions", "**", "*.jsonl"), recursive=True)
    for path in sorted(paths, key=os.path.getmtime, reverse=True):
        if os.path.getmtime(path) < since:
            break
        try:
            if _project_rollout(path, root):
                return path
        except (OSError, ValueError):
            continue
    raise ValueError("近期未找到当前项目的 Codex 主会话")


def _record_usage(state: dict, event: dict) -> None:
    if event.get("type") != "event_msg":
        return
    payload = event["payload"]
    kind = payload.get("type")
    if kind == "task_started":
        turn = payload.get("turn_id")
        state["active"] = turn
        if turn and turn not in state["turns"]:
            state["turns"][turn] = dict.fromkeys(USAGE_FIELDS, 0)
            state["turns"][turn].update(started=event.get("timestamp"), calls=0, completed=False)
    elif kind == "task_complete":
        turn = payload.get("turn_id")
        if turn in state["turns"]:
            state["turns"][turn]["completed"] = True
        if state["active"] == turn:
            state["active"] = None
    elif kind == "token_count" and state["active"] in state["turns"]:
        info = payload.get("info") or {}
        totals = info.get("total_token_usage") or {}
        usage = info.get("last_token_usage") or {}
        snapshot = totals.get("total_tokens")
        if not usage or not isinstance(snapshot, int) or snapshot == state["last_total"]:
            return
        state["last_total"] = snapshot
        turn = state["turns"][state["active"]]
        for key in USAGE_FIELDS:
            turn[key] += usage.get(key) or 0
        turn["calls"] += 1


def usage_summary(path: str, root: str, limit: int) -> dict:
    if not _project_rollout(path, root):
        raise ValueError("请指定当前项目的 Codex 主会话日志")
    folder = os.path.join(root, ".kh", "tmp", "session-usage")
    path = os.path.abspath(path)
    key = hashlib.sha256(os.path.normcase(path).encode("utf-8")).hexdigest()
    cache = os.path.join(folder, key + ".json")
    try:
        with open(cache, encoding="utf-8") as handle:
            state = json.load(handle)
    except (OSError, ValueError):
        state = {}
    with open(path, "rb") as source:
        stat = os.fstat(source.fileno())
        identity = [stat.st_dev, stat.st_ino]
        if state.get("schema") != 1 or state.get("identity") != identity or state["offset"] > stat.st_size:
            state = dict(schema=1, identity=identity, offset=0, active=None, last_total=None, turns={})
        source.seek(state["offset"])
        before = source.tell()
        while line := source.readline():
            if not line.endswith(b"\n"):
                break
            _record_usage(state, json.loads(line))
            state["offset"] = source.tell()
    consumed = state["offset"] - before
    if consumed or not os.path.isfile(cache):
        os.makedirs(folder, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=folder, mode="w", encoding="utf-8", delete=False) as handle:
            json.dump(state, handle, separators=(",", ":"))
            pending = handle.name
        os.replace(pending, cache)
    turns = []
    for turn_id, turn in list(state["turns"].items())[-limit:]:
        turns.append({"turn": turn_id, **turn, "uncached_input_tokens": turn["input_tokens"] - turn["cached_input_tokens"]})
    return {"turns": turns, "scanned_bytes": consumed, "cache": cache}


def _bigrams(text: str) -> set[str]:
    text = re.sub(r"\s+", "", text.lower())
    return {text[i:i + 2] for i in range(len(text) - 1)}


def _cluster(items: list[tuple[str, str]], threshold: float = 0.5) -> list[dict]:
    """Greedy clustering of (session id, text) by character-bigram overlap."""
    groups: list[dict] = []
    for sid, text in items:
        grams = _bigrams(text[:200])
        if len(grams) < 3:
            continue
        for group in groups:
            if len(grams & group["grams"]) / max(1, len(grams | group["grams"])) >= threshold:
                group["sessions"].add(sid)
                group["count"] += 1
                break
        else:
            groups.append({"grams": grams, "sessions": {sid}, "count": 1, "example": excerpt(text)})
    return groups


def mine(sessions: list[dict], config: dict) -> dict:
    need = config["session_min_occurrences"]
    # forked and child sessions carry copies of the parent's messages (same text, same time): count each once
    seen, said = set(), []
    for session in sessions:
        for text, stamp in session["users"]:
            key = (text, stamp[:16]) if stamp else (text, session["id"])
            if key not in seen:
                seen.add(key)
                said.append((session["id"], text))
    asks = [(sid, u) for sid, u in said if not CORRECTION.match(u)]
    fixes = [(sid, u) for sid, u in said if CORRECTION.match(u)]
    requests = [{"sessions": len(g["sessions"]), "times": g["count"], "example": g["example"]}
                for g in _cluster(asks) if len(g["sessions"]) >= need]
    corrections = [{"sessions": len(g["sessions"]), "times": g["count"], "example": g["example"]}
                   for g in _cluster(fixes, 0.4) if g["count"] >= 2]
    width = config["session_min_steps"]
    runs: dict[tuple, set] = defaultdict(set)
    for session in sessions:
        acting = [s for s in session["steps"] if s and not GENERIC.match(s)]
        steps = [s for i, s in enumerate(acting) if i == 0 or s != acting[i - 1]]
        for i in range(len(steps) - width + 1):
            gram = tuple(steps[i:i + width])
            if len(set(gram)) >= max(3, width // 2):
                runs[gram].add(session["id"])
    procedures = sorted(({"steps": list(g), "sessions": len(ids)} for g, ids in runs.items() if len(ids) >= need),
                        key=lambda p: -p["sessions"])
    kept = []
    for proc in procedures:  # drop runs that are a shifted copy of one already kept
        if not any(len(set(proc["steps"]) & set(k["steps"])) >= width - 1 for k in kept):
            kept.append(proc)
    return {"sessions": len(sessions), "requests": sorted(requests, key=lambda r: -r["sessions"])[:10],
            "procedures": kept[:5], "corrections": sorted(corrections, key=lambda c: -c["times"])[:10]}


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--days", type=int, default=30)
    parser.add_argument("--home", default=os.path.expanduser("~"), help=argparse.SUPPRESS)
    parser.add_argument("--root", default=ROOT, help=argparse.SUPPRESS)
    parser.add_argument("--out", help=argparse.SUPPRESS)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--usage", nargs="?", const="", metavar="ROLLOUT", help="读取单个 Codex 会话的 Token 用量")
    parser.add_argument("--turns", type=int, default=5, help="显示最近多少轮 Token 统计")
    args = parser.parse_args(argv)
    root = os.path.abspath(args.root)
    since = time.time() - args.days * 86400
    if args.usage is not None:
        if args.turns < 1:
            parser.error("--turns 须为正整数")
        try:
            path = args.usage or _latest_rollout(args.home, root, since)
            result = usage_summary(path, root, args.turns)
        except (OSError, ValueError) as error:
            print(f"读取 Token 统计失败：{error}", file=sys.stderr)
            return 1
        print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
        return 0
    sessions = claude_sessions(args.home, root, since) + codex_sessions(args.home, root, since)
    result = {"days": args.days, **mine(sessions, settings(root))}
    out = args.out or os.path.join(root, ".kh", "tmp", "session-mining.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as handle:
        json.dump(result, handle, ensure_ascii=False, indent=2)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    print(f"{result['sessions']} sessions of this project in the last {args.days} days (details: {out})")
    for title, key in (("Repeated requests", "requests"), ("Repeated procedures", "procedures"),
                       ("Repeated corrections", "corrections")):
        print(f"{title}: {len(result[key])}")
        for item in result[key]:
            body = " -> ".join(item["steps"]) if "steps" in item else item["example"]
            print(f"  [{item['sessions']} sessions] {body}")
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main())
