"""Verify a server-local media archive in a fresh isolated directory."""
import argparse
from dataclasses import asdict, dataclass
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


@dataclass(frozen=True)
class MediaRecoveryReport:
    checked_at: str
    directory: str
    files: int
    archive_bytes: int
    manifest_sha256: str
    service_state: str
    passed: bool
    scope: str = "本机媒体归档及解压摘要比对；不验证数据库同一时点、异机副本、视频播放或图片内容"


def main() -> int:
    parser = argparse.ArgumentParser(description="只在服务器新目录验证媒体备份，不替换生产文件")
    parser.add_argument("--host", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.@-]*", args.host):
        parser.error("SSH主机格式不正确")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    log_path = logs / f"media-restore-{stamp}.log"
    report_path = logs / f"media-restore-{stamp}.json"
    remote = r'''
set -euo pipefail
umask 077
cd /
test -d /var/lib/shanshang/media
drill_dir=$(mktemp -d /var/lib/shanshang/backups/media-drill.XXXXXX)
printf 'DRILL_DIR=%s\n' "$drill_dir"
cd /var/lib/shanshang
find media -type f -exec sha256sum {} + | LC_ALL=C sort > "$drill_dir/source-before.sha256"
tar -czf "$drill_dir/media.tar.gz" media
gzip -t "$drill_dir/media.tar.gz"
find media -type f -exec sha256sum {} + | LC_ALL=C sort > "$drill_dir/source-after.sha256"
cmp "$drill_dir/source-before.sha256" "$drill_dir/source-after.sha256"
mkdir "$drill_dir/restored"
tar -xzf "$drill_dir/media.tar.gz" -C "$drill_dir/restored"
cd "$drill_dir/restored"
find media -type f -exec sha256sum {} + | LC_ALL=C sort > "$drill_dir/restored.sha256"
cmp "$drill_dir/source-before.sha256" "$drill_dir/restored.sha256"
printf 'FILES=%s\n' "$(wc -l < "$drill_dir/restored.sha256")"
printf 'ARCHIVE_BYTES=%s\n' "$(stat -c %s "$drill_dir/media.tar.gz")"
printf 'MANIFEST_SHA256=%s\n' "$(sha256sum "$drill_dir/restored.sha256" | cut -d' ' -f1)"
printf 'SERVICE_STATE=%s\n' "$(systemctl is-active shanshang)"
'''
    print(f"日志：{log_path}", flush=True)
    with log_path.open("w", encoding="utf-8") as log:
        try:
            result = subprocess.run(
                ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", args.host,
                 "cd / && runuser -u shanshang -- bash -s"],
                input=remote.encode("utf-8"), stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            log.write(f"执行未完成：{error}\n")
            print("媒体恢复验证未完成，详见日志")
            return 1
        output = result.stdout.decode("utf-8", errors="replace")
        log.write(output)
        print(output, end="", flush=True)
        if result.returncode:
            print("媒体恢复验证未通过，隔离目录保留供复核")
            return result.returncode
        fields: dict[str, str] = dict(line.split("=", 1) for line in output.splitlines() if "=" in line)
        directory = fields.get("DRILL_DIR", "")
        if not re.fullmatch(r"/var/lib/shanshang/backups/media-drill\.[A-Za-z0-9]+", directory):
            raise ValueError("返回的隔离目录不正确")
        if not re.fullmatch(r"[a-f0-9]{64}", fields.get("MANIFEST_SHA256", "")):
            raise ValueError("返回的摘要不正确")
        files, archive_bytes = int(fields["FILES"]), int(fields["ARCHIVE_BYTES"])
        if files < 0 or archive_bytes <= 0:
            raise ValueError("返回的文件数量或大小不正确")
        report = MediaRecoveryReport(
            checked_at=datetime.now().astimezone().isoformat(), directory=directory, files=files,
            archive_bytes=archive_bytes, manifest_sha256=fields["MANIFEST_SHA256"],
            service_state=fields["SERVICE_STATE"], passed=fields["SERVICE_STATE"] == "active",
        )
        report_path.write_text(json.dumps(asdict(report), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        log.write(f"\nreport={report_path}\n")
        print(f"报告：{report_path}")
        return 0 if report.passed else 1


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
