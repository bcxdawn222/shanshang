"""准备量体所需的 Pose 运行时；试穿视频不运行本地分割。"""
from pathlib import Path
import hashlib
import gzip
import logging
import shutil
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.2.2"
POSE_MODEL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task"


def main() -> None:
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(logs / "prepare-head-runtime.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    if not npm:
        raise RuntimeError("需要已安装的Node.js和npm")
    result = subprocess.run([npm, "install", "--save-exact", f"@mediapipe/tasks-vision@{VERSION}"],
                            cwd=ROOT / "apps/device", capture_output=True, text=True, encoding="utf-8")
    logging.info("%s", result.stdout)
    if result.stderr:
        logging.info("%s", result.stderr)
    result.check_returncode()
    destination = ROOT / "apps/device/public/head-runtime"
    destination.mkdir(parents=True, exist_ok=True)
    source = ROOT / "apps/device/node_modules/@mediapipe/tasks-vision"
    for file in (source / "wasm").glob("*"):
        if file.name.startswith("vision_wasm_module_internal.") and file.suffix in (".js", ".wasm"):
            shutil.copyfile(file, destination / file.name)
    pose = destination / "pose_landmarker_lite.task"
    if not pose.exists():
        with urllib.request.urlopen(POSE_MODEL, timeout=60) as response:
            payload = response.read()
        if len(payload) < 1_000_000 or b"PK" not in payload[:8]:
            raise RuntimeError("Pose模型下载格式不正确")
        pose.write_bytes(payload)
    license_file = destination / "LICENSE.txt"
    if not license_file.exists():
        # Apache-2.0 的通用条款随 TypeScript 已在本机提供，避免准备运行时依赖 GitHub 连通。
        license_text = ROOT / "apps/admin/node_modules/typescript/LICENSE.txt"
        shutil.copyfile(license_text, license_file)
    (destination / "NOTICE.txt").write_text(
        "MediaPipe Tasks Vision 1.2.2\nAuthor: mediapipe@google.com\nRuntime License: Apache-2.0\n"
        "Source: https://github.com/google-ai-edge/mediapipe\n"
        f"Pose Landmarker Lite: {POSE_MODEL}\n", encoding="utf-8")
    for name in ("vision_wasm_internal.js", "vision_wasm_internal.wasm", "face.tflite",
                 "face-full-range.tflite", "face-full-range.tflite.gz",
                 "selfie_multiclass.tflite", "selfie_multiclass.tflite.gz"):
        old = destination / name
        if old.exists():
            old.unlink()
    for file in sorted(destination.iterdir()):
        if file.suffix in (".wasm", ".js", ".tflite", ".task"):
            packed = gzip.compress(file.read_bytes(), compresslevel=9, mtime=0)
            file.with_suffix(file.suffix + ".gz").write_bytes(packed)
            logging.info("预压缩 %s: %s -> %s bytes", file.name, file.stat().st_size, len(packed))
    for file in sorted(destination.iterdir()):
        logging.info("%s %s SHA256 %s", file, file.stat().st_size, hashlib.sha256(file.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
