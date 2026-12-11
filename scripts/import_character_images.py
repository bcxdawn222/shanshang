"""整理用户角色素材，通过现有后台接口导入指定商户的设备。"""
import argparse
from dataclasses import asdict, dataclass
from datetime import datetime
import hashlib
import json
import logging
from pathlib import Path, PurePosixPath
import subprocess
import tarfile

from PIL import Image, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[1]
FOLDERS = {
    "1动漫": ("anime", "动漫"),
    "2卡通": ("cartoon", "卡通"),
    "3科幻": ("future", "科幻"),
    "4游戏": ("game", "游戏"),
    "5武侠": ("martial", "武侠"),
}


@dataclass
class ImageEntry:
    title: str
    category: str
    file: str
    sha256: str
    source: str
    sort: int


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["prepare", "upload", "verify"])
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--stage", type=Path, required=True)
    parser.add_argument("--host", default="root@47.100.226.164")
    parser.add_argument("--bind-address")
    parser.add_argument("--merchant", default="demo")
    args = parser.parse_args()
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log_path = logs / f"character-images-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                        handlers=[logging.FileHandler(log_path, encoding="utf-8"),
                                  logging.StreamHandler()])
    stage = args.stage.resolve()
    if not stage.is_relative_to(logs.resolve()):
        parser.error("整理目录必须位于项目 logs 内")
    stage.mkdir(parents=True, exist_ok=True)
    if args.action == "prepare":
        if not args.archive:
            parser.error("prepare 需要 --archive")
        listing = subprocess.run(["tar", "-tf", str(args.archive)], check=True,
                                 capture_output=True, encoding="utf-8").stdout.splitlines()
        names = []
        for name in listing:
            member = PurePosixPath(name)
            if member.is_absolute() or ".." in member.parts:
                raise ValueError(f"压缩包路径无效：{name}")
            if member.suffix.lower() != ".png":
                continue
            if len(member.parts) != 3 or member.parts[1] not in FOLDERS:
                raise ValueError(f"图片分类未匹配：{name}")
            names.append(name)
        if not names:
            raise ValueError("没有找到分类角色图片")
        source_dir = stage / "source"
        source_dir.mkdir(exist_ok=True)
        subprocess.run(["tar", "-xf", str(args.archive), "-C", str(source_dir), *names],
                       check=True)
        entries: list[ImageEntry] = []
        for index, name in enumerate(names):
            relative = PurePosixPath(name)
            category, label = FOLDERS[relative.parts[1]]
            source = source_dir.joinpath(*relative.parts)
            with Image.open(source) as image:
                image.verify()
            if source.stat().st_size > 10 * 1024 * 1024:
                raise ValueError(f"原图超过上传上限：{name}")
            entries.append(ImageEntry(
                title=f"{label}·{relative.stem}", category=category,
                file=f"images/{index:03d}.png",
                sha256=hashlib.sha256(source.read_bytes()).hexdigest(),
                source=str(relative), sort=index,
            ))
        manifest = stage / "manifest.json"
        manifest.write_text(json.dumps([asdict(item) for item in entries],
                                      ensure_ascii=False, indent=2), encoding="utf-8")
        sheet = Image.new("RGB", (1280, ((len(entries) + 7) // 8) * 228), "white")
        draw = ImageDraw.Draw(sheet)
        font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 12)
        for index, entry in enumerate(entries):
            x, y = index % 8 * 160, index // 8 * 228
            with Image.open(source_dir.joinpath(*PurePosixPath(entry.source).parts)) as image:
                thumbnail = ImageOps.contain(image.convert("RGB"), (152, 198))
                sheet.paste(thumbnail, (x + (160 - thumbnail.width) // 2, y))
            draw.text((x + 3, y + 200), entry.title[:12], font=font, fill="black")
        sheet.save(stage / "review.jpg", quality=90)
        with tarfile.open(stage / "payload.tar", "w") as package:
            package.add(manifest, arcname="manifest.json")
            package.add(ROOT / "scripts/import_character_images.ts", arcname="import.ts")
            for entry in entries:
                package.add(source_dir.joinpath(*PurePosixPath(entry.source).parts),
                            arcname=entry.file)
        logging.info("已整理%d张原图，未压缩或修改画质；清单 %s；预览 %s",
                     len(entries), manifest, stage / "review.jpg")
        return
    if not all(c.isalnum() or c in ".@_-" for c in args.host + args.merchant):
        parser.error("主机或商户参数无效")
    network = ["-b", args.bind_address] if args.bind_address else []
    ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network, args.host]
    remote_dir = "/var/lib/shanshang/imports/" + stage.name
    if not all(c.isalnum() or c in "-_" for c in stage.name):
        parser.error("整理目录名称只能包含字母、数字、连字符和下划线")
    if args.action == "upload":
        subprocess.run([*ssh, f"install -d -o shanshang -g shanshang {remote_dir}"],
                       check=True, timeout=30)
        with (stage / "payload.tar").open("rb") as payload:
            subprocess.run([*ssh, f"runuser -u shanshang -- tar -xf - -C {remote_dir}"],
                           stdin=payload, check=True, timeout=240)
    else:
        subprocess.run([*ssh, f"cat > {remote_dir}/import.ts"],
                       input=(ROOT / "scripts/import_character_images.ts").read_bytes(),
                       check=True, timeout=30)
    command = (f"cd /opt/shanshang/current/server && "
               f"node --env-file=/etc/shanshang/server.env {remote_dir}/import.ts "
               f"{args.merchant} {'--apply' if args.action == 'upload' else '--verify'}")
    process = subprocess.Popen([*ssh, command], stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, encoding="utf-8", errors="replace")
    for line in process.stdout:
        logging.info("%s", line.rstrip())
    code = process.wait()
    if code:
        raise RuntimeError(f"角色导入或核验失败，退出码 {code}；请查看 {log_path}")
    logging.info("操作完成，日志 %s", log_path)


if __name__ == "__main__":
    main()
