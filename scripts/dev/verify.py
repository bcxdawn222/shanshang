#!/usr/bin/env python
"""Control the app for verification: start it, check it is worth driving, keep evidence, stop what this started.

The project describes its own app in ``scripts/verify/control.json`` (services to start, how to tell each is ready,
read-only doctor checks). This script is the same everywhere, so every agent drives the app the same way and a
verification never leaves processes behind or kills somebody else's.

  python scripts/dev/verify.py up [service ...]        start what is not running yet; wait until each is ready
  python scripts/dev/verify.py doctor                   read-only: is this instance worth driving? (exit 1 if not)
  python scripts/dev/verify.py evidence <feature> [-- <command ...>]
                                                        make the evidence folder; with a command, run it and keep
                                                        one file per run, NN-command.txt: the command, time, exit
                                                        code, then ``--- stdout`` and ``--- stderr`` sections. It
                                                        prints only sizes and the path (``--echo`` prints it all)
  python scripts/dev/verify.py evidence <feature> --tag old -- <command ...>
  python scripts/dev/verify.py compare <feature> old new [--ignore <regex>]
                                                        same recipe on two versions (old and new code, two stacks):
                                                        compare their evidence file by file; exit 1 on any difference
  python scripts/dev/verify.py down [service ...]       stop only the processes ``up`` started (never by name)
  python scripts/dev/verify.py status                   what ``up`` started and whether it is still alive

control.json:

  {"services": [{"name": "backend", "cwd": ".", "run": "mvn spring-boot:run",
                 "ready": {"url": "http://localhost:${BACKEND_PORT:-8080}/actuator/health"}, "timeout": 300,
                 "env": {"SPRING_PROFILES_ACTIVE": "dev"}}],
   "doctor": [{"name": "backend health", "url": "http://localhost:${BACKEND_PORT:-8080}/actuator/health",
               "expect_status": 200, "expect_text": "UP"},
              {"name": "test database reachable", "cmd": "mysql -h ${DB_HOST} -e 'select 1'"}]}

A deployed instance (staging, a shared test server) has no ``services``: ``up`` and ``down`` do nothing and doctor
checks that instance, read-only. ``"shell": "bash"`` (or ``pwsh``, or a full path) runs ``run``, doctor ``cmd`` and
evidence commands in that shell instead of the platform default (cmd.exe on Windows), so a recipe such as
``ssh host 'python3 - GET /health' < tool.py`` works the same on every machine.

A doctor check may add ``"show": true`` (print its output, for example a version), ``"warn": true`` (report a
failure without failing doctor), or ``"commit": true``: its output names the commit the target runs, and doctor
fails unless that commit contains the one under test (``VERIFY_COMMIT``, default HEAD). A shared target runs what
was deployed, not what is checked out; a result on a target without your commit is not evidence for it.

``ready`` is ``{"url": ...}`` (any HTTP answer below 500) or ``{"log": "<regex>"}`` (a line in the service log).
``${VAR}`` and ``${VAR:-default}`` come from the environment, then from ``.env`` at the project root, so ports and
accounts differ per machine or worktree without editing this file. An entry with a ``confirm`` field is still a
guess: doctor prints it until someone checks it and removes the field. ``compare_ignore`` (a list of regexes) masks
values that legitimately differ between two runs, such as timestamps and generated ids.

State, logs and evidence stay under ``.kh/tmp/`` (git-ignored). Running ``up`` twice, or after a crash, converges:
a recorded process counts only if the same process (same id and start time) is still alive.
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request

for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8")

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
CONFIG = os.path.join("scripts", "verify", "control.json")
TMP = os.path.join(ROOT, ".kh", "tmp", "verify")
STATE = os.path.join(TMP, "state.json")
EVIDENCE = os.path.join(ROOT, ".kh", "tmp", "evidence")
VAR = re.compile(r"\$\{(\w+)(?::-([^}]*))?\}")
WINDOWS = os.name == "nt"


def _dotenv() -> dict[str, str]:
    values = {}
    path = os.path.join(ROOT, ".env")
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    key, _, value = line.removeprefix("export ").partition("=")
                    values[key.strip()] = value.strip().strip("'\"")
    return values


def environment() -> dict[str, str]:
    return {**_dotenv(), **os.environ}


def expand(text: str, env: dict[str, str]) -> str:
    def one(match: re.Match) -> str:
        name, default = match.group(1), match.group(2)
        if env.get(name):
            return env[name]
        if default is not None:
            return default
        raise SystemExit(f"${{{name}}} is not set: put it in .env at the project root (git-ignored) or the environment")
    return VAR.sub(one, text)


def load_config(path: str, required: bool = True) -> dict:
    full = os.path.join(ROOT, path)
    if not os.path.isfile(full):
        if not required:
            return {}
        raise SystemExit(f"{path} not found: describe the app's services and doctor checks there (see kh-verify)")
    with open(full, encoding="utf-8") as handle:
        return json.load(handle)


def shell_command(text: str, config: dict, env: dict[str, str]) -> tuple[str | list[str], bool]:
    """The interpreter for ``run``, doctor ``cmd`` and evidence commands: ``"shell"`` in control.json (``bash``,
    ``pwsh``, ``powershell`` or a full path, ``${VAR}`` allowed). Without it the platform default runs them: cmd.exe on
    Windows, where the single quotes and ``<`` redirects of a bash recipe break. Returns Popen's args and ``shell``."""
    shell = expand(str(config.get("shell") or ""), env).strip()
    if not shell:
        return text, True
    # resolve through PATH first: Windows CreateProcess looks in System32 before PATH, where bash.exe is WSL's
    shell = shutil.which(shell) or shell
    if os.path.splitext(os.path.basename(shell))[0].lower() in ("pwsh", "powershell"):
        return [shell, "-NoProfile", "-NonInteractive", "-Command", text], False
    return [shell, "-c", text], False


def read_state() -> dict:
    try:
        with open(STATE, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return {}


def write_state(state: dict) -> None:
    os.makedirs(TMP, exist_ok=True)
    temp = STATE + ".tmp"
    with open(temp, "w", encoding="utf-8") as handle:
        json.dump(state, handle, indent=2)
    os.replace(temp, STATE)


def started_at(pid: int) -> str | None:
    """A token for when the process started, or None if it is gone. A pid reused by another program gets a different
    token, so a stale record never makes us touch someone else's process."""
    if WINDOWS:
        import ctypes
        from ctypes import wintypes
        kernel = ctypes.windll.kernel32
        handle = kernel.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return None
        try:
            code = wintypes.DWORD()
            if not kernel.GetExitCodeProcess(handle, ctypes.byref(code)) or code.value != 259:  # STILL_ACTIVE
                return None
            times = [wintypes.FILETIME() for _ in range(4)]
            if not kernel.GetProcessTimes(handle, *[ctypes.byref(t) for t in times]):
                return None
            return str((times[0].dwHighDateTime << 32) | times[0].dwLowDateTime)
        finally:
            kernel.CloseHandle(handle)
    try:
        with open(f"/proc/{pid}/stat", encoding="utf-8") as handle:
            fields = handle.read().rsplit(")", 1)[1].split()
        return None if fields[0] == "Z" else fields[19]
    except OSError:
        pass
    result = subprocess.run(["ps", "-o", "stat=,lstart=", "-p", str(pid)], capture_output=True, text=True)
    out = result.stdout.strip()
    return None if not out or out.startswith("Z") else out.split(None, 1)[-1]


def alive(record: dict) -> bool:
    return bool(record) and started_at(record["pid"]) == record.get("token")


def kill_tree(pid: int) -> None:
    if WINDOWS:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(pid)], capture_output=True)
        return
    try:
        os.killpg(pid, signal.SIGTERM)
        for _ in range(50):
            if started_at(pid) is None:
                return
            time.sleep(0.1)
        os.killpg(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def probe_url(url: str, timeout: float = 3.0) -> tuple[int | None, str]:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            return response.status, response.read(65536).decode("utf-8", "replace")
    except urllib.error.HTTPError as error:
        return error.code, error.read(65536).decode("utf-8", "replace")
    except (urllib.error.URLError, OSError, ValueError) as error:
        return None, str(error)


def tail(path: str, lines: int = 30) -> str:
    try:
        with open(path, encoding="utf-8", errors="replace") as handle:
            return "".join(handle.readlines()[-lines:])
    except OSError:
        return ""


def is_ready(service: dict, record: dict, env: dict) -> bool:
    ready = service.get("ready") or {}
    if "url" in ready:
        status, _ = probe_url(expand(ready["url"], env))
        return status is not None and status < 500
    if "log" in ready:
        return re.search(ready["log"], tail(record["log"], 100000)) is not None
    return True


def pick(config: dict, names: list[str]) -> list[dict]:
    services = config.get("services") or []
    unknown = set(names) - {s["name"] for s in services}
    if unknown:
        raise SystemExit(f"Unknown service(s): {', '.join(sorted(unknown))}; control.json has "
                         f"{', '.join(s['name'] for s in services) or 'none'}")
    return [s for s in services if not names or s["name"] in names]


def cmd_up(args) -> int:
    config, env, state = load_config(args.config), environment(), read_state()
    failed = False
    for service in pick(config, args.services):
        name, record = service["name"], state.get(service["name"])
        if alive(record) and is_ready(service, record, env):
            print(f"  {name}: already up (pid {record['pid']})")
            continue
        if alive(record):
            print(f"  {name}: was started (pid {record['pid']}) but is not ready; waiting")
        else:
            os.makedirs(os.path.join(TMP, "logs"), exist_ok=True)
            log = os.path.join(TMP, "logs", f"{name}.log")
            command = expand(service["run"], env)
            proc_env = {**env, **{k: expand(str(v), env) for k, v in (service.get("env") or {}).items()}}
            argv, use_shell = shell_command(command, config, env)
            with open(log, "w", encoding="utf-8") as out:
                kwargs = ({"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if WINDOWS
                          else {"start_new_session": True})
                proc = subprocess.Popen(argv, shell=use_shell, cwd=os.path.join(ROOT, service.get("cwd", ".")),
                                        env=proc_env, stdout=out, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                                        **kwargs)
            record = {"pid": proc.pid, "token": started_at(proc.pid), "log": log, "run": command,
                      "started": datetime.datetime.now().isoformat(timespec="seconds")}
            state[name] = record
            write_state(state)
            print(f"  {name}: started (pid {proc.pid}), log {os.path.relpath(log, ROOT)}")
        deadline = time.time() + float(service.get("timeout", 180))
        while time.time() < deadline:
            if not alive(record):
                print(f"  {name}: exited before it was ready. Last log lines:\n{tail(record['log'])}")
                state.pop(name, None)
                write_state(state)
                failed = True
                break
            if is_ready(service, record, env):
                print(f"  {name}: ready")
                break
            time.sleep(1)
        else:
            print(f"  {name}: not ready after {service.get('timeout', 180)}s (still running; `down` stops it). "
                  f"Last log lines:\n{tail(record['log'])}")
            failed = True
    return 1 if failed else 0


def run_check(check: dict, config: dict, env: dict[str, str]) -> tuple[str | None, str]:
    """One doctor check: (what is wrong or None, its output)."""
    if "url" in check:
        status, body = probe_url(expand(check["url"], env), float(check.get("timeout", 5)))
        want = check.get("expect_status", 200)
        if status != want:
            return f"HTTP {status if status is not None else 'no answer'} (want {want}) {body[:200]}", body
        if check.get("expect_text") and check["expect_text"] not in body:
            return f"answer does not contain {check['expect_text']!r}: {body[:200]}", body
        return None, body
    if "cmd" in check:
        argv, use_shell = shell_command(expand(check["cmd"], env), config, env)
        result = subprocess.run(argv, shell=use_shell, cwd=ROOT, env=env, capture_output=True,
                                text=True, encoding="utf-8", errors="replace", timeout=float(check.get("timeout", 60)))
        output = result.stdout + result.stderr
        if result.returncode != check.get("expect_exit", 0):
            return f"exit {result.returncode}: {output.strip()[-300:]}", output
        return None, output
    return "a doctor check needs a url or a cmd", ""


def git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True, encoding="utf-8",
                          errors="replace")


def commit_check(output: str, env: dict[str, str]) -> tuple[str | None, str]:
    """A shared target (staging) runs what was deployed, not what is checked out. The check's output names the
    deployed commit; it must contain the commit under test (``VERIFY_COMMIT``, default HEAD), or a result there is
    not evidence for the change."""
    found = re.search(r"\b[0-9a-f]{7,40}\b", output)
    if not found:
        return "no commit id in the output: print the deployed commit (git sha)", output
    deployed, wanted = found.group(0), env.get("VERIFY_COMMIT") or "HEAD"
    if git("rev-parse", "--verify", "--quiet", f"{deployed}^{{commit}}").returncode != 0:
        return f"the target runs {deployed}, which this clone does not have: `git fetch`, then run doctor again", output
    tested = git("rev-parse", "--short", wanted).stdout.strip() or wanted
    if git("merge-base", "--is-ancestor", wanted, deployed).returncode != 0:
        return (f"the target runs {deployed}, which does not contain {tested} ({wanted}): a result there is not "
                f"evidence for this change. Deploy it first, or verify where it runs"), output
    return None, f"target runs {deployed}, contains {tested}"


def cmd_doctor(args) -> int:
    config, env, state = load_config(args.config), environment(), read_state()
    problems, notes = [], []
    for service in config.get("services") or []:
        record = state.get(service["name"])
        if not record:
            notes.append(f"{service['name']}: not started by this script (run `up`, or drive an instance you own)")
        elif not alive(record):
            problems.append(f"{service['name']}: the process `up` started is gone; see {os.path.relpath(record['log'], ROOT)}")
    for check in config.get("doctor") or []:
        label = check.get("name") or check.get("url") or check.get("cmd")
        problem, output = run_check(check, config, env)
        if problem is None and check.get("commit"):
            problem, verdict = commit_check(output, env)
            output = verdict
        if problem is None:
            print(f"  ok   {label}")
        elif check.get("warn"):
            print(f"  warn {label}: {problem}")
        else:
            problems.append(f"{label}: {problem}")
        if (check.get("show") or check.get("commit")) and output.strip():
            for line in output.strip().splitlines()[:20]:
                print(f"       {line}")
    for item in [config, *(config.get("services") or []), *(config.get("doctor") or [])]:
        if item.get("confirm"):
            notes.append(f"unconfirmed guess in control.json ({item.get('name', 'top level')}): {item['confirm']}")
    for line in notes:
        print(f"  note {line}")
    for line in problems:
        print(f"  FAIL {line}")
    if not config.get("doctor"):
        print("  FAIL no doctor checks in control.json: add at least one read-only check that the app answers")
        return 1
    print("Worth driving" if not problems else "Not worth driving: fix the above, or `down` and `up` again")
    return 1 if problems else 0


def cmd_down(args) -> int:
    state = read_state()
    names = args.services or list(state)
    for name in names:
        record = state.pop(name, None)
        if not record:
            print(f"  {name}: nothing recorded")
        elif alive(record):
            kill_tree(record["pid"])
            print(f"  {name}: stopped (pid {record['pid']})")
        else:
            print(f"  {name}: already gone")
    write_state(state)
    print(f"Evidence is kept in {os.path.relpath(EVIDENCE, ROOT)}")
    return 0


def cmd_status(args) -> int:
    del args
    state = read_state()
    if not state:
        print("Nothing started by this script")
    for name, record in state.items():
        print(f"  {name}: pid {record['pid']} {'alive' if alive(record) else 'gone'}, started {record['started']}, "
              f"log {os.path.relpath(record['log'], ROOT)}")
    return 0


def _slug(text: str) -> str:
    return re.sub(r"[^\w.-]+", "-", text).strip("-") or "feature"


def cmd_evidence(args) -> int:
    while args.command[:1] in (["--tag"], ["--echo"]):  # REMAINDER keeps options given after <feature>
        if args.command[0] == "--echo":
            args.echo, args.command = True, args.command[1:]
        elif len(args.command) > 1:
            args.tag, args.command = args.command[1], args.command[2:]
        else:
            break
    slug = _slug(args.feature)
    folder = (os.path.join(EVIDENCE, slug, _slug(args.tag)) if args.tag
              else os.path.join(EVIDENCE, f"{datetime.date.today():%Y%m%d}-{slug}"))
    os.makedirs(folder, exist_ok=True)
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command:
        print(os.path.relpath(folder, ROOT))
        return 0
    number = sum(1 for n in os.listdir(folder) if n.endswith("-command.txt")) + 1
    text = command[0] if len(command) == 1 else subprocess.list2cmdline(command)
    env = environment()
    argv, use_shell = shell_command(text, load_config(args.config, required=False), env)
    result = subprocess.run(argv, shell=use_shell, cwd=ROOT, env=env, capture_output=True, text=True,
                            encoding="utf-8", errors="replace")
    path = os.path.join(folder, f"{number:02d}-command.txt")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(f"$ {text}\n# at {datetime.datetime.now().isoformat(timespec='seconds')}\n"
                     f"# exit {result.returncode}\n--- stdout\n{result.stdout}\n--- stderr\n{result.stderr}")
    if args.echo:
        sys.stdout.write(result.stdout)
        sys.stderr.write(result.stderr)
    elif result.returncode != 0 and result.stderr.strip():  # a failure says why without flooding the context
        print("\n".join(result.stderr.strip().splitlines()[-15:]), file=sys.stderr)
    print(f"[evidence] exit {result.returncode}, stdout {len(result.stdout.encode('utf-8'))} bytes, "
          f"stderr {len(result.stderr.encode('utf-8'))} bytes, kept in {os.path.relpath(path, ROOT)} "
          f"(read the parts you need; --echo prints it all)")
    return result.returncode


def _normalized(path: str, ignore: list[re.Pattern]) -> list[str]:
    with open(path, encoding="utf-8", errors="replace") as handle:
        # the command line and the time are how it was run, not what the app did (ports differ between two copies)
        lines = [line.rstrip("\n") for line in handle if not line.startswith(("# at ", "$ "))]
    for pattern in ignore:
        lines = [pattern.sub("<ignored>", line) for line in lines]
    return lines


def _image_diff(a: str, b: str) -> str | None:
    """None when the images are the same pixels; otherwise a short description. Falls back to comparing bytes
    when Pillow is not installed (identical files are still identical; different bytes are reported as different)."""
    with open(a, "rb") as fa, open(b, "rb") as fb:
        if fa.read() == fb.read():
            return None
    try:
        from PIL import Image, ImageChops
    except ImportError:
        return "bytes differ (install Pillow for a pixel comparison)"
    with Image.open(a) as ia, Image.open(b) as ib:
        if ia.size != ib.size:
            return f"size {ia.size} vs {ib.size}"
        box = ImageChops.difference(ia.convert("RGBA"), ib.convert("RGBA")).getbbox()
        return None if box is None else f"pixels differ inside {box}"


def cmd_compare(args) -> int:
    """Compare the evidence of one feature between two tags, file by file (same names)."""
    import difflib
    config = load_config(args.config) if os.path.isfile(os.path.join(ROOT, args.config)) else {}
    ignore = [re.compile(p) for p in [*(config.get("compare_ignore") or []), *args.ignore]]
    base = os.path.join(EVIDENCE, _slug(args.feature))
    left, right = os.path.join(base, _slug(args.a)), os.path.join(base, _slug(args.b))
    for folder in (left, right):
        if not os.path.isdir(folder):
            raise SystemExit(f"No evidence at {os.path.relpath(folder, ROOT)}: record it with "
                             f"`verify.py evidence {args.feature} --tag <tag> -- <command>` first")
    names = sorted(set(os.listdir(left)) | set(os.listdir(right)))
    differences = 0
    for name in names:
        a, b = os.path.join(left, name), os.path.join(right, name)
        if not (os.path.isfile(a) and os.path.isfile(b)):
            differences += 1
            print(f"  DIFF {name}: only in {args.a if os.path.isfile(a) else args.b}")
            continue
        if name.lower().endswith((".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp")):
            problem = _image_diff(a, b)
        else:
            la, lb = _normalized(a, ignore), _normalized(b, ignore)
            problem = None if la == lb else "\n".join(
                list(difflib.unified_diff(la, lb, args.a, args.b, lineterm="", n=1))[:40])
        if problem is None:
            print(f"  same {name}")
        else:
            differences += 1
            print(f"  DIFF {name}:\n{problem}")
    print(f"{differences} difference(s) between {args.a} and {args.b} for {args.feature}"
          + ("" if differences else ": same behavior"))
    return 1 if differences else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", default=CONFIG, help=f"default {CONFIG}")
    sub = parser.add_subparsers(dest="command_name", required=True)
    for name, fn in (("up", cmd_up), ("down", cmd_down)):
        p = sub.add_parser(name)
        p.add_argument("services", nargs="*")
        p.set_defaults(fn=fn)
    sub.add_parser("doctor").set_defaults(fn=cmd_doctor)
    sub.add_parser("status").set_defaults(fn=cmd_status)
    p = sub.add_parser("evidence")
    p.add_argument("feature")
    p.add_argument("--tag", help="keep it under evidence/<feature>/<tag>/ for compare (for example old, new)")
    p.add_argument("--echo", action="store_true", help="also print the command's whole stdout and stderr")
    p.add_argument("command", nargs=argparse.REMAINDER)
    p.set_defaults(fn=cmd_evidence)
    p = sub.add_parser("compare")
    p.add_argument("feature")
    p.add_argument("a")
    p.add_argument("b")
    p.add_argument("--ignore", action="append", default=[], help="regex for values that legitimately differ")
    p.set_defaults(fn=cmd_compare)
    args = parser.parse_args()
    return args.fn(args)


if __name__ == "__main__":
    sys.exit(main())
