"""构建固定设备身份版 Windows 广告机安装包，输出构建日志。"""
from datetime import datetime
import json
from pathlib import Path
import logging
import os
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
KIOSK = ROOT.parent / "magicmirror-dual"


def main() -> None:
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"kiosk-build-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    node = shutil.which("node")
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not node or not npm:
        raise RuntimeError("需要 Node.js 和 npm")
    electron = KIOSK / "node_modules/electron"
    electron_version = json.loads((electron / "package.json").read_text(encoding="utf-8"))["version"]
    if (electron / "dist/version").read_text(encoding="utf-8").strip() != electron_version:
        raise RuntimeError("本机 Electron 运行库版本与已安装依赖不一致")
    for name in ["main.cjs", "preload.cjs", "shanshang-identity.mjs"]:
        subprocess.run([node, "--check", str(KIOSK / "electron" / name)], check=True)
    with log_path.open("a", encoding="utf-8") as output:
        process = subprocess.Popen([npm, "run", "pack:win", "--",
                                    f"--config.electronDist={electron / 'dist'}"], cwd=KIOSK, stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
        for line in process.stdout:
            print(line, end="", flush=True)
            output.write(line)
            output.flush()
        code = process.wait()
    if code:
        raise RuntimeError(f"安装包构建失败，退出码 {code}")
    version = json.loads((KIOSK / "package.json").read_text(encoding="utf-8"))["version"]
    installer = KIOSK / f"dist-pack/MagicMirrorDual-Setup-{version}.exe"
    if not installer.is_file():
        raise FileNotFoundError(installer)
    logging.info("安装包：%s，大小：%s 字节", installer, installer.stat().st_size)
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
