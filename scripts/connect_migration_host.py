"""使用交互口令检查目标服务器，并可配置本机已有公钥用于迁移。"""
import argparse
from datetime import datetime
import getpass
import logging
from pathlib import Path
import shlex

import paramiko

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("host")
    parser.add_argument("--public-key", type=Path)
    args = parser.parse_args()
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"migration-host-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    client = paramiko.SSHClient()
    client.load_host_keys(str(Path.home() / ".ssh/known_hosts"))
    client.set_missing_host_key_policy(paramiko.RejectPolicy())
    password = getpass.getpass("目标服务器 root SSH 口令（不记录）：")
    client.connect(args.host, username="root", password=password, timeout=20,
                   auth_timeout=20, allow_agent=False, look_for_keys=False)
    password = ""
    try:
        command = ("hostname; uname -sr; cat /etc/os-release; id; "
                   "command -v nginx; command -v node; command -v rsync; command -v certbot; "
                   "command -v python3; df -h /; ss -lntp; "
                   "find /opt -maxdepth 2 -mindepth 1 -type d 2>/dev/null | head -40")
        _, stdout, stderr = client.exec_command(command, timeout=30)
        logging.info("目标环境：\n%s", stdout.read().decode("utf-8", errors="replace"))
        error = stderr.read().decode("utf-8", errors="replace")
        if error:
            logging.info("诊断：%s", error)
        if stdout.channel.recv_exit_status():
            raise RuntimeError("目标环境检查失败")
        if args.public_key:
            public_key = args.public_key.read_text(encoding="utf-8").strip()
            if not public_key.startswith(("ssh-ed25519 ", "ssh-rsa ")):
                raise ValueError("仅接受现有 OpenSSH 公钥")
            command = ("set -eu; umask 077; mkdir -p /root/.ssh; "
                       "touch /root/.ssh/authorized_keys; "
                       f"grep -qxF {shlex.quote(public_key)} /root/.ssh/authorized_keys || "
                       f"printf '%s\\n' {shlex.quote(public_key)} >> /root/.ssh/authorized_keys; "
                       "chmod 700 /root/.ssh; chmod 600 /root/.ssh/authorized_keys")
            _, stdout, stderr = client.exec_command(command, timeout=20)
            if stdout.channel.recv_exit_status():
                raise RuntimeError(stderr.read().decode("utf-8", errors="replace"))
            logging.info("已为迁移配置本机公钥：%s", args.public_key)
        logging.info("日志：%s", log_path)
    finally:
        client.close()


if __name__ == "__main__":
    main()
