"""Start and stop only services launched by this workspace entry point."""
from dataclasses import dataclass
from datetime import datetime
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys


@dataclass
class Service:
    pid: int
    action: str


def validate_pid(pid: object) -> int:
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0:
        raise ValueError(f"Invalid PID: {pid!r}")
    return pid


def is_managed_command(command: str, root: Path, action: str, *, allow_relative: bool = False) -> bool:
    normalized = command.replace("\\", "/").lower()
    expected = str(root / "scripts/manage.py").replace("\\", "/").lower()
    path_re = rf"(?:{re.escape(expected)}|(?:\./)?scripts/manage\.py)" if allow_relative else re.escape(expected)
    token_re = re.compile(rf"(?:^|[\s\"']){path_re}[\"']?\s+{re.escape(action.lower())}(?:\s|$)")
    return bool(token_re.search(normalized))


def process_command(pid: int) -> str:
    safe_pid = validate_pid(pid)
    if os.name == "nt":
        result = subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command",
             "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
             f"(Get-CimInstance Win32_Process -Filter 'ProcessId={safe_pid}').CommandLine"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15, check=True)
    else:
        result = subprocess.run(["ps", "-p", str(safe_pid), "-o", "args="],
                                capture_output=True, text=True, timeout=15, check=False)
    return result.stdout.strip()


def stop(root: Path, logs: Path, action: str, pid: int | None = None) -> None:
    state_file = logs / f"{action}.process.json"
    if pid is None:
        if not state_file.exists():
            raise ValueError(f"No managed service: {action}")
        try:
            raw = json.loads(state_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as err:
            raise ValueError("Invalid service state") from err
        if not isinstance(raw, dict) or raw.get("action") != action:
            raise ValueError("Invalid service state")
        service = Service(pid=validate_pid(raw.get("pid")), action=raw["action"])
    else:
        service = Service(pid=validate_pid(pid), action=action)
    def unlink_matching_state() -> None:
        if pid is None:
            state_file.unlink(missing_ok=True)
            return
        if not state_file.exists():
            return
        try:
            recorded = json.loads(state_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return
        if isinstance(recorded, dict) and recorded.get("pid") == service.pid and recorded.get("action") == action:
            state_file.unlink(missing_ok=True)

    command = process_command(service.pid)
    if not command:
        unlink_matching_state()
        print(f"Already stopped: {action}")
        return
    # 显式PID用于接管本次调用者已核实的前台入口；自动停止始终要求绝对项目路径。
    if not is_managed_command(command, root, action, allow_relative=pid is not None):
        raise ValueError("Refusing to stop a process outside this workspace service")
    if os.name == "nt":
        result = subprocess.run(["taskkill.exe", "/PID", str(service.pid), "/T", "/F"],
                                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=15)
        # 子进程结束后父入口会自行退出，taskkill可能在同一时刻报告父PID已不可操作。
        if result.returncode and process_command(service.pid):
            raise RuntimeError(result.stderr.strip())
    else:
        try:
            if os.getpgid(service.pid) == service.pid:
                os.killpg(service.pid, signal.SIGTERM)
            else:
                os.kill(service.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    unlink_matching_state()
    print(f"Stopped: {action} PID {service.pid}")


def start(root: Path, logs: Path, action: str, port: int | None, env: dict[str, str]) -> None:
    state_file = logs / f"{action}.process.json"
    if state_file.exists():
        try:
            raw = json.loads(state_file.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            raw = None
        if isinstance(raw, dict) and isinstance(raw.get("pid"), int) and not isinstance(raw.get("pid"), bool) and raw["pid"] > 0:
            existing_cmd = process_command(raw["pid"])
            if existing_cmd and is_managed_command(existing_cmd, root, action):
                raise ValueError(f"Managed service already exists: {action}")
    command = [sys.executable, str(root / "scripts/manage.py"), action]
    if port:
        command.extend(["--port", str(port)])
    log_file = logs / f"{action}-background-{datetime.now():%Y%m%d-%H%M%S}.log"
    with log_file.open("w", encoding="utf-8") as output:
        options = {"creationflags": subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP |
                   subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {"start_new_session": True}
        process = subprocess.Popen(command, cwd=root, env=env, stdin=subprocess.DEVNULL,
                                   stdout=output, stderr=subprocess.STDOUT, **options)
    state_file.write_text(json.dumps({"pid": process.pid, "action": action}), encoding="utf-8")
    print(f"Started: {action} PID {process.pid}; log: {log_file}")
