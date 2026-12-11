"""发布网站下载页和已验证的 Windows 安装包，保留应用及设备数据。"""
import argparse
from datetime import datetime, timezone
import hashlib
import ipaddress
import json
import logging
from pathlib import Path
import re
import subprocess
import tarfile
import time
import urllib.request
from verify_device_release import build_public_opener

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT.parent / "magicmirror-dual/package.json").read_text(encoding="utf-8"))["version"]
NAME = f"MagicMirrorDual-Setup-{VERSION}.exe"
# 下载页对外文件名；客户端自动更新校验仍要求 NAME，latest.json 不改。
PUBLIC_NAME = f"ntylxxgc-Setup-{VERSION}.exe"
ANDROID_META = json.loads((ROOT / "apps/android/app/build/outputs/apk/release/output-metadata.json").read_text(encoding="utf-8"))
ANDROID_ELEMENT = ANDROID_META["elements"][0]
ANDROID_VERSION_NAME = str(ANDROID_ELEMENT["versionName"])
ANDROID_VERSION_CODE = int(ANDROID_ELEMENT["versionCode"])
ANDROID_APK_SRC = ROOT / "apps/android/app/build/outputs/apk/release" / str(ANDROID_ELEMENT["outputFile"])
ANDROID_APK_NAME = f"ShanshangLive-Android-{ANDROID_VERSION_NAME}.apk"
BEGIN = "# BEGIN SHANSHANG DOWNLOADS"
END = "# END SHANSHANG DOWNLOADS"


def sha256(filename: Path) -> str:
    digest = hashlib.sha256()
    with filename.open("rb") as source:
        while chunk := source.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    parser.add_argument("--reuse-installer", action="store_true", help="只更新页面和路由，校验后复用已发布安装包")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("SSH 主机格式错误")
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"kiosk-download-publish-{stamp}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=[
        logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler(),
    ])
    if args.bind_address:
        urllib.request.install_opener(build_public_opener(str(args.bind_address), direct=True))
    installer = ROOT.parent / "magicmirror-dual/dist-pack" / NAME
    guide = ROOT / "docs/06-使用说明/设备码保存与广告机绑定说明.txt"
    template = (ROOT / "deploy/nginx/shanshang.conf").read_text(encoding="utf-8")
    snippet = template[template.index(BEGIN):template.index(END) + len(END)] + "\n"
    output = ROOT / "deploy/out"
    output.mkdir(exist_ok=True)
    snippet_file = output / "kiosk-download-locations.conf"
    snippet_file.write_text(snippet, encoding="utf-8")
    if not ANDROID_APK_SRC.is_file():
        raise FileNotFoundError(f"找不到已签名的安卓 Release APK：{ANDROID_APK_SRC}")
    android_digest = sha256(ANDROID_APK_SRC)
    android_size = ANDROID_APK_SRC.stat().st_size
    android_manifest = {
        "schemaVersion": 1,
        "versionCode": ANDROID_VERSION_CODE,
        "versionName": ANDROID_VERSION_NAME,
        "minAndroidSdk": 29,
        "apkUrl": f"https://ntylxxgc.top/mc/download/android/{ANDROID_APK_NAME}",
        "sha256": android_digest,
        "sizeBytes": android_size,
        "mandatory": False,
        "releaseNotes": f"闪裳Live 安卓广告机 Kiosk {ANDROID_VERSION_NAME} 正式签名版",
    }
    android_manifest_file = output / "android-latest.json"
    android_manifest_file.write_text(json.dumps(android_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    digest = sha256(installer)
    win_size = installer.stat().st_size
    windows_manifest = {
        "schemaVersion": 1,
        "version": VERSION,
        "exeUrl": f"/mc/download/{NAME}",
        "sha256": digest,
        "sizeBytes": win_size,
        "publishedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "mandatory": False,
        "releaseNotes": f"闪裳广告机 Windows 客户端 {VERSION}：单应用直进、无悬浮球、内置自托管自动更新",
    }
    windows_manifest_file = output / "windows-latest.json"
    windows_manifest_file.write_text(json.dumps(windows_manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    archive = output / f"kiosk-download-{stamp}.tar"
    with tarfile.open(archive, "w") as package:
        files = [(guide, "device-guide.txt"),
                 (ROOT / "deploy/download/index.html", "index.html"),
                 (snippet_file, "locations.conf"),
                 (windows_manifest_file, "windows/latest.json"),
                 (ANDROID_APK_SRC, f"android/{ANDROID_APK_NAME}"),
                 (android_manifest_file, "android/latest.json")]
        if not args.reuse_installer:
            files.append((installer, NAME))
        for filename, name in files:
            package.add(filename, arcname=name)
    logging.info("Windows 安装包 SHA256=%s，大小=%s，版本=%s", digest, win_size, VERSION)
    logging.info("Android APK SHA256=%s，大小=%s，版本=%s (%s)", android_digest, android_size, ANDROID_VERSION_NAME, ANDROID_VERSION_CODE)
    network = ["-o", f"BindAddress={args.bind_address}"] if args.bind_address else []
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network, args.host]
    remote_archive = f"/tmp/shanshang-kiosk-download-{stamp}.tar"
    started = time.monotonic()
    transfer = subprocess.Popen([*ssh, f"cat > {remote_archive}"], stdin=subprocess.PIPE,
                                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        sent = 0
        last_log = started
        with archive.open("rb") as source:
            while chunk := source.read(1024 * 1024):
                transfer.stdin.write(chunk)
                sent += len(chunk)
                if time.monotonic() - last_log >= 5:
                    logging.info("上传 %s / %s 字节", sent, archive.stat().st_size)
                    last_log = time.monotonic()
        transfer.stdin.close()
        error = transfer.stderr.read().decode("utf-8", errors="replace")
        if transfer.wait():
            raise RuntimeError(error)
    finally:
        if transfer.poll() is None:
            transfer.terminate()
            transfer.wait(timeout=15)
    logging.info("上传完成，用时 %.1f 秒", time.monotonic() - started)
    remote = f"""
set -eu
archive='{remote_archive}'
root='/opt/shanshang/downloads'
release="$root/{VERSION}-{stamp}"
config='/etc/nginx/shanshang-locations.conf'
backup='/var/backups/shanshang/downloads-{stamp}'
test "$(sha256sum "$archive" | cut -d' ' -f1)" = '{sha256(archive)}'
test ! -e "$release"
mkdir -p "$release" "$backup"
tar -xf "$archive" -C "$release"
if test '{int(args.reuse_installer)}' = 1; then
  test "$(sha256sum "$root/current/{NAME}" | cut -d' ' -f1)" = '{digest}'
  cp "$root/current/{NAME}" "$release/{NAME}"
fi
test "$(sha256sum "$release/{NAME}" | cut -d' ' -f1)" = '{digest}'
test -s "$release/windows/latest.json"
test "$(sha256sum "$release/android/{ANDROID_APK_NAME}" | cut -d' ' -f1)" = '{android_digest}'
test -s "$release/android/latest.json"
cp -p "$config" "$backup/locations.conf"
previous="$(readlink -f "$root/current" || true)"
printf '%s\\n' "$previous" > "$backup/previous"
chmod 755 "$root" "$release"
find "$release" -type d -exec chmod 755 {{}} +
find "$release" -type f -exec chmod 644 {{}} +
python3 - "$config" "$release/locations.conf" <<'PY'
import os
from pathlib import Path
import sys
config=Path(sys.argv[1])
snippet=Path(sys.argv[2]).read_text(encoding='utf-8')
text=config.read_text(encoding='utf-8')
begin='{BEGIN}'
end='{END}'
if text.count(begin)!=text.count(end) or text.count(begin)>1:
    raise RuntimeError('下载配置标记不完整，未修改配置')
if begin in text:
    text=text[:text.index(begin)]+snippet+text[text.index(end)+len(end):]
else:
    text=text.rstrip()+'\\n\\n'+snippet
temporary=config.with_suffix('.download-next')
temporary.write_text(text,encoding='utf-8')
os.replace(temporary,config)
PY
mv "$release/locations.conf" "$backup/published-snippet.conf"
rollback() {{
  cp -p "$backup/locations.conf" "$config"
  if test -n "$previous"; then
    ln -s "$previous" "$root/rollback-{stamp}"
    mv -Tf "$root/rollback-{stamp}" "$root/current"
  else
    rm -f "$root/current"
  fi
  nginx -t && systemctl reload nginx
}}
ln -s "$release" "$root/next-{stamp}"
mv -Tf "$root/next-{stamp}" "$root/current"
if ! nginx -t; then rollback; exit 1; fi
if ! systemctl reload nginx; then rollback; exit 1; fi
ready=0
# reload 返回时旧工作进程可能仍在处理连接；用只存在于新配置的对外文件名判断新路由已生效。
for attempt in $(seq 1 20); do
  if curl -fsSI http://127.0.0.1/mc/download/{PUBLIC_NAME} >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
if test "$ready" != 1; then rollback; exit 1; fi
if ! curl -fsSI http://127.0.0.1/mc/download/{NAME}; then
  rollback; exit 1
fi
if ! curl -fsS --resolve ntylxxgc.top:443:127.0.0.1 https://ntylxxgc.top/mc/download/ >/dev/null; then
  rollback; exit 1
fi
if ! curl -fsS http://127.0.0.1/mc/download/windows/latest.json >/dev/null; then
  rollback; exit 1
fi
if ! curl -fsSI http://127.0.0.1/mc/download/android/{ANDROID_APK_NAME} >/dev/null; then
  rollback; exit 1
fi
if ! curl -fsS http://127.0.0.1/mc/download/android/latest.json >/dev/null; then
  rollback; exit 1
fi
sha256sum "$root/current/{NAME}"
sha256sum "$root/current/android/{ANDROID_APK_NAME}"
readlink -f "$root/current"
systemctl is-active shanshang
"""
    result = subprocess.run([*ssh, "bash -s"], input=remote.encode(), capture_output=True, timeout=90)
    logging.info("发布结果：\n%s", result.stdout.decode("utf-8", errors="replace"))
    if result.stderr:
        logging.info("发布诊断：\n%s", result.stderr.decode("utf-8", errors="replace"))
    result.check_returncode()
    size = installer.stat().st_size
    for host in (args.host.rsplit("@", 1)[-1],):
        base = f"http://{host}/mc/download/"
        with urllib.request.urlopen(base, timeout=30) as response:
            if response.read() != (ROOT / "deploy/download/index.html").read_bytes():
                raise RuntimeError(f"下载页内容不一致：{base}")
        for public_name, (first, last) in [(n, r) for n in (NAME, PUBLIC_NAME) for r in [(0, 1023), (size - 1024, size - 1)]]:
            request = urllib.request.Request(base + public_name, headers={"Range": f"bytes={first}-{last}"})
            with urllib.request.urlopen(request, timeout=30) as response, installer.open("rb") as source:
                source.seek(first)
                if response.status != 206 or response.read() != source.read(last - first + 1):
                    raise RuntimeError(f"公开下载范围内容不一致：{base}")
                if response.headers.get("Content-Range") != f"bytes {first}-{last}/{size}":
                    raise RuntimeError("公开下载文件大小不一致")
                if public_name not in response.headers.get("Content-Disposition", ""):
                    raise RuntimeError("安装包下载文件名不一致")
        with urllib.request.urlopen(base + "windows/latest.json", timeout=30) as response:
            live_win_manifest = json.loads(response.read().decode("utf-8"))
            if live_win_manifest.get("sha256") != digest or live_win_manifest.get("sizeBytes") != size or live_win_manifest.get("version") != VERSION:
                raise RuntimeError("Windows latest.json 校验不一致")
        with urllib.request.urlopen(base + "android/latest.json", timeout=30) as response:
            live_manifest = json.loads(response.read().decode("utf-8"))
            if live_manifest.get("sha256") != android_digest or live_manifest.get("sizeBytes") != android_size:
                raise RuntimeError("Android latest.json 校验不一致")
        for first, last in [(0, 1023), (android_size - 1024, android_size - 1)]:
            request = urllib.request.Request(base + f"android/{ANDROID_APK_NAME}", headers={"Range": f"bytes={first}-{last}"})
            with urllib.request.urlopen(request, timeout=30) as response, ANDROID_APK_SRC.open("rb") as source:
                source.seek(first)
                if response.status != 206 or response.read() != source.read(last - first + 1):
                    raise RuntimeError(f"Android APK 公开下载范围内容不一致：{base}")
                if response.headers.get("Content-Range") != f"bytes {first}-{last}/{android_size}":
                    raise RuntimeError("Android APK 公开下载文件大小不一致")
                if ANDROID_APK_NAME not in response.headers.get("Content-Disposition", ""):
                    raise RuntimeError("Android APK 下载文件名不一致")
        logging.info("公开下载验证通过：%s（Windows + Android 安装包、manifest、文件头尾及断点续传）", base)
    logging.info("完整日志：%s", log_path)


if __name__ == "__main__":
    main()
