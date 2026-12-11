"""为已确认的生产版本安装免费本地录像转换组件，不修改业务配置。"""
import argparse
from datetime import datetime
import ipaddress
import hashlib
import logging
from pathlib import Path
import re
import subprocess
import shutil
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--expected-release", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host) or not re.fullmatch(r"[a-zA-Z0-9_.-]+", args.expected_release):
        parser.error("Invalid host or release")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(logs / f"recording-server-{datetime.now():%Y%m%d-%H%M%S}.log", encoding="utf-8"),
        logging.StreamHandler()])
    # 此构建来自FFmpeg下载页链接的BtbN发行渠道，固定哈希防止latest链接变更。
    digest = "7de6b1272a0ec2539c717f03a9eaade58c5f461ba32d18b709eec4265912ae84"
    archive = logs / f"ffmpeg-8.1-{digest[:12]}.tar.xz"
    if not archive.exists():
        url = "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/latest/ffmpeg-n8.1-latest-linux64-gpl-8.1.tar.xz"
        logging.info("下载发行组件：%s", url)
        with urllib.request.urlopen(url, timeout=120) as response, archive.open("wb") as output:
            shutil.copyfileobj(response, output)
    if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
        raise RuntimeError("FFmpeg发行组件哈希不符，拒绝安装")
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    subprocess.run(["scp", "-o", "BatchMode=yes", *network, str(archive),
                    f"{args.host}:/tmp/{archive.name}"], check=True)
    remote = r"""set -euo pipefail
test "$(basename "$(readlink -f /opt/shanshang/current)")" = '@RELEASE@'
if ! command -v ffmpeg >/dev/null || ! command -v ffprobe >/dev/null; then
  test "$(uname -m)" = x86_64
  test "$(sha256sum '/tmp/@ARCHIVE@' | cut -d' ' -f1)" = '@DIGEST@'
  tools='/opt/shanshang/tools/ffmpeg-8.1-@SHORT@'
  test ! -e "$tools"
  install -d "$tools"
  tar -xJf '/tmp/@ARCHIVE@' -C "$tools" --strip-components=1
  "$tools/bin/ffmpeg" -version
  "$tools/bin/ffprobe" -version
  test ! -e /usr/local/bin/ffmpeg
  test ! -e /usr/local/bin/ffprobe
  ln -s "$tools/bin/ffmpeg" /usr/local/bin/ffmpeg
  ln -s "$tools/bin/ffprobe" /usr/local/bin/ffprobe
fi
ffmpeg -version | head -n 1
ffprobe -version | head -n 1
ffmpeg -hide_banner -encoders 2>/dev/null | grep 'libx264 '
df -h /var/lib/shanshang
echo 'PASS 视频组件就绪，业务、支付、免费名单和Nginx配置未改'
""".replace("@RELEASE@", args.expected_release).replace("@ARCHIVE@", archive.name).replace("@DIGEST@", digest).replace("@SHORT@", digest[:12])
    network = ["-b", str(args.bind_address)] if args.bind_address else []
    command = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network, args.host, "bash -s"]
    logging.info("COMMAND: %s", subprocess.list2cmdline(command))
    process = subprocess.run(command, input=remote.encode("utf-8"), capture_output=True)
    logging.info("OUTPUT:\n%s\n%s\nEXIT: %s", process.stdout.decode("utf-8", errors="replace"),
                 process.stderr.decode("utf-8", errors="replace"), process.returncode)
    process.check_returncode()


if __name__ == "__main__":
    main()
