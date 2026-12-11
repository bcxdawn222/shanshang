"""按用户指定顺序更新两张入口图，原始附件不改动。"""
import argparse
from datetime import datetime
import hashlib
import logging
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--online", required=True, type=Path)
    parser.add_argument("--character", required=True, type=Path)
    args = parser.parse_args()
    (ROOT / "logs").mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(ROOT / "logs" / f"home-photos-{datetime.now():%Y%m%d-%H%M%S}.log", encoding="utf-8"),
        logging.StreamHandler()])
    for key, source in (("ads", args.online), ("drama", args.character)):
        if not source.is_file() or source.suffix.lower() not in (".jpg", ".jpeg"):
            raise ValueError(f"需要已存在的JPEG文件：{source}")
        target = ROOT / f"apps/device/src/assets/home-photos/{key}.jpg"
        backup = ROOT / "logs" / "home-photos-before-recording" / target.name
        backup.parent.mkdir(exist_ok=True)
        if not backup.exists():
            shutil.copyfile(target, backup)
        shutil.copyfile(source, target)
        digest = hashlib.sha256(source.read_bytes()).hexdigest()
        if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
            raise RuntimeError("入口图复制核验失败")
        logging.info("PASS %s -> %s SHA256 %s；旧图 %s", source, target, digest, backup)


if __name__ == "__main__":
    main()
