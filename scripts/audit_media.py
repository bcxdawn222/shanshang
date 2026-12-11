"""Run metadata-only media checks through SSH, retaining a local report."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser(description="只读检查媒体引用，不读取或复制图片内容")
    parser.add_argument("--host", help="使用现有SSH密钥的主机")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if not args.self_test and not args.host:
        parser.error("需要 --host 或 --self-test")
    if args.host and not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.@-]*", args.host):
        parser.error("SSH主机格式不正确")
    source = (ROOT / "scripts/audit_media.mjs").read_bytes()
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    log_path = logs / f"media-audit-{stamp}.log"
    report_path = logs / f"media-audit-{stamp}.json"
    if args.self_test:
        node = shutil.which("node")
        if not node:
            raise RuntimeError("Node.js is required")
        command = [node, "--input-type=module", "-", "--self-test"]
    else:
        command = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", args.host,
                   "cd /opt/shanshang/current/server && runuser -u shanshang -- /usr/local/bin/node --input-type=module -"]
    print(f"日志：{log_path}", flush=True)
    with log_path.open("w", encoding="utf-8") as log:
        result = subprocess.run(command, cwd=ROOT / "apps/server", input=source,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
        output = result.stdout.decode("utf-8", errors="replace")
        log.write(output)
        print(output, end="", flush=True)
        if result.returncode:
            return result.returncode
        if args.self_test:
            return 0
        raw: object = json.loads(output)
        if not isinstance(raw, dict) or type(raw.get("passed")) is not bool:
            raise ValueError("媒体审查返回格式不正确")
        # 原始报告只在外部结果边界解析，此处只保存审查证据，不传入业务代码。
        report_path.write_text(json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        log.write(f"\nreport={report_path}\n")
        print(f"报告：{report_path}")
        return 0 if raw["passed"] else 1


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
