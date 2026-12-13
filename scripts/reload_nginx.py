"""证书更新后重新加载 nginx，保留文件日志。"""
import logging
from pathlib import Path
import subprocess


def main() -> None:
    directory = Path("/var/lib/shanshang/logs")
    directory.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(directory / "nginx-reload.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    subprocess.run(["/usr/sbin/nginx", "-t"], check=True)
    subprocess.run(["/usr/bin/systemctl", "reload", "nginx"], check=True)
    logging.info("nginx 已重新加载证书")


if __name__ == "__main__":
    main()
