"""生成独立买断款源码与构建副本，不读取生产配置或数据库。"""
import argparse
from dataclasses import asdict, dataclass
from datetime import datetime
import hashlib
import json
import logging
import os
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]
GUIDE = "docs/06-使用说明/共创款与买断款交付说明.md"
SCRIPTS = (
    "manage.py", "manage.sh", "process_control.py", "install.py", "install.sh",
    "prepare_head_runtime.py", "prepare_head_runtime.sh", "export_docs.py",
    "deploy_admin.py", "deploy_admin.sh", "deploy_subscription.py",
    "deploy_subscription.sh", "deploy_subscription_remote.sh",
    "subscription-release-check.mjs", "character-recording-check.mjs",
    "verify_device_release.py", "verify_device_release.sh",
)


@dataclass(frozen=True)
class Plan:
    edition: str
    destination: str
    files: list[str]


def source_files() -> list[Path]:
    result: list[Path] = []
    for app in ("server", "admin", "device"):
        folder = ROOT / "apps" / app
        for name in ("src", "public"):
            if (folder / name).is_dir():
                result.extend(file for file in (folder / name).rglob("*") if file.is_file())
        for name in ("package.json", "package-lock.json", "tsconfig.json", "vite.config.js",
                     "index.html", ".env.example"):
            if (folder / name).is_file():
                result.append(folder / name)
    result.extend(file for file in (ROOT / "packages/shared/src").rglob("*") if file.is_file())
    result.extend(ROOT / name for name in (
        "packages/shared/package.json", "packages/shared/buildEdition.ts", GUIDE,
        "deploy/server.env.example",
    ))
    result.extend(ROOT / "scripts" / name for name in SCRIPTS)
    for name in ("nginx", "systemd"):
        result.extend(file for file in (ROOT / "deploy" / name).rglob("*") if file.is_file())
    return sorted(set(result))


def hashes(folder: Path) -> dict[str, str]:
    return {str(file.relative_to(folder)): hashlib.sha256(file.read_bytes()).hexdigest()
            for file in folder.rglob("*") if file.is_file()}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--destination", type=Path, default=ROOT.parent / "shanshang-buyout")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    destination = args.destination.resolve()
    if destination == ROOT or destination.is_relative_to(ROOT) or ROOT.is_relative_to(destination):
        parser.error("买断副本必须使用与共创项目分离的目录")
    files = source_files()
    plan = Plan("buyout", str(destination), [file.relative_to(ROOT).as_posix() for file in files])
    if args.dry_run:
        print(json.dumps(asdict(plan), ensure_ascii=False))
        return
    if destination.exists():
        raise FileExistsError(f"拒绝覆盖已存在副本：{destination}")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(logs / f"package-buyout-{stamp}.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    before = {app: hashes(ROOT / f"apps/{app}/dist") for app in ("admin", "device")}
    env = {**os.environ, "PRODUCT_EDITION": "buyout", "FRONTEND_OUT_DIR": "dist-buyout"}
    subprocess.run([sys.executable, str(ROOT / "scripts/manage.py"), "build", "admin", "device"],
                   cwd=ROOT, env=env, check=True)
    for app, expected in before.items():
        if hashes(ROOT / f"apps/{app}/dist") != expected:
            raise RuntimeError(f"共创款{app}构建被意外修改")
    missing = [str(file) for file in files if not file.is_file()]
    if missing:
        raise FileNotFoundError(f"交付源文件缺失：{missing}")
    destination.mkdir(parents=True, exist_ok=False)
    for file in files:
        target = destination / file.relative_to(ROOT)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(file, target)
    for app in ("admin", "device"):
        shutil.copytree(ROOT / f"apps/{app}/dist-buyout", destination / f"apps/{app}/dist")
    (destination / "product-edition.json").write_text(
        json.dumps({"edition": "buyout"}, indent=2) + "\n", encoding="utf-8")
    with (destination / "买断款交付说明.txt").open("w", encoding="utf-8-sig", newline="\r\n") as output:
        output.write((ROOT / GUIDE).read_text(encoding="utf-8"))
    manifest = hashes(destination)
    (destination / "SHA256.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    output = ROOT / "deploy/out"
    output.mkdir(exist_ok=True)
    archive = output / f"shanshang-buyout-{stamp}.zip"
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as package:
        for file in sorted(destination.rglob("*")):
            if file.is_file():
                package.write(file, file.relative_to(destination).as_posix())
    logging.info("买断副本：%s；%s个文件；共创两端dist哈希未变", destination, len(manifest))
    logging.info("交付包：%s；SHA256 %s", archive, hashlib.sha256(archive.read_bytes()).hexdigest())


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
