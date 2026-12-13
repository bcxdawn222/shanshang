"""本轮十六张角色素材的局部修补、对照检查与现有接口替换入口。"""
import argparse
from dataclasses import asdict, dataclass
from datetime import datetime
import hashlib
import ipaddress
import json
import logging
from pathlib import Path
import re
import subprocess
import tarfile

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps
from skimage.restoration import inpaint_biharmonic

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "logs/character-images-20261107"
STAGE = ROOT / "logs/character-image-edit-20261108"


@dataclass
class Entry:
    title: str
    category: str
    file: str
    sha256: str
    source: str
    sort: int


@dataclass
class Patch:
    title: str
    category: str
    file: str
    sha256: str
    originalSha256: str
    width: int
    height: int
    changedPixels: int


def digest(file: Path) -> str:
    return hashlib.sha256(file.read_bytes()).hexdigest()


def prepare() -> None:
    entries = [Entry(**item) for item in json.loads(
        (SOURCE / "manifest.json").read_text(encoding="utf-8"))]
    targets = [entry for entry in entries if entry.category == "cartoon"
               or entry.source.endswith("/03生化危机4艾达王.png")]
    assert len(targets) == 16
    destination = STAGE / "images"
    destination.mkdir(parents=True, exist_ok=True)
    font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 17)
    review = Image.new("RGB", (1600, 4 * 520), "#eeeeee")
    details = Image.new("RGB", (1200, 16 * 96), "#eeeeee")
    review_draw, details_draw = ImageDraw.Draw(review), ImageDraw.Draw(details)
    leon = next(entry for entry in entries if entry.source.endswith("/02生化危机4里昂.png"))
    leon_file = SOURCE / "source" / leon.source
    assert digest(leon_file) == leon.sha256
    # 坐标仅适用于本批已核对的原始图片，不是通用水印检测器。
    logo = np.array(Image.open(leon_file).convert("RGB").crop((36, 1525, 454, 1608)))
    red, green, blue = (logo[:, :, channel].astype(float) for channel in range(3))
    white = (np.minimum(np.minimum(red, green), blue) > 90) & (logo.max(2) - logo.min(2) < 80)
    crimson = (red > 100) & (red > green * 1.8) & (red > blue * 1.5)
    alpha = np.where(white | crimson, 255, 0).astype(np.uint8)
    logo_image = Image.fromarray(np.dstack((logo, alpha)))
    logo_image.save(STAGE / "resident-evil-4-logo.png")
    patches: list[Patch] = []
    for index, entry in enumerate(targets):
        original = SOURCE / "source" / entry.source
        assert digest(original) == entry.sha256
        image = Image.open(original).convert("RGB")
        pixels = np.array(image)
        height, width = pixels.shape[:2]
        mask = np.zeros((height, width), np.uint8)
        if entry.category == "cartoon":
            assert (width, height) == (1152, 2048), entry.title
            box = (940, 1978, 1140, 2033)
        else:
            assert (width, height) == (800, 1428)
            box = (57, 518, 165, 565)
        left, top, right, bottom = box
        mask[top:bottom, left:right] = 255
        context = (slice(top - 20, min(height, bottom + 20)),
                   slice(left - 20, min(width, right + 20)))
        repaired = inpaint_biharmonic(pixels[context], mask[context] > 0, channel_axis=-1)
        result_pixels = pixels.copy()
        local = result_pixels[context]
        local[mask[context] > 0] = np.rint(repaired[mask[context] > 0] * 255).astype(np.uint8)
        output = Image.fromarray(result_pixels)
        permitted = mask > 0
        if entry.category == "game":
            badge = logo_image.resize((356, 71), Image.Resampling.LANCZOS)
            output.paste(badge, (30, 1298), badge)
            permitted[1298:1369, 30:386] = True
        result = np.array(output)
        changed = np.any(result != pixels, axis=2)
        assert not np.any(changed & ~permitted), entry.title
        assert 0 < np.count_nonzero(changed) < width * height * 0.03, entry.title
        file = f"images/{index:03d}.png"
        output.save(STAGE / file)
        with Image.open(STAGE / file) as saved:
            assert saved.size == image.size
            assert np.array_equal(np.array(saved), result)
        patches.append(Patch(entry.title, entry.category, file, digest(STAGE / file),
                             entry.sha256, width, height, int(changed.sum())))
        x, y = index % 4 * 400, index // 4 * 520
        thumbnail = ImageOps.contain(output, (380, 480))
        review.paste(thumbnail, (x + (400 - thumbnail.width) // 2, y))
        review_draw.text((x + 8, y + 486), entry.title, font=font, fill="black")
        crop = (box[0] - 8, box[1] - 8, box[2] + 8, box[3] + 8)
        for column, source in enumerate((image, output)):
            detail = source.crop(crop)
            details.paste(detail, (280 + column * 400, index * 96 + 8))
        details_draw.text((8, index * 96 + 16), entry.title, font=font, fill="black")
    (STAGE / "manifest.json").write_text(
        json.dumps([asdict(item) for item in patches], ensure_ascii=False, indent=2), encoding="utf-8")
    review.save(STAGE / "review.jpg", quality=95)
    details.save(STAGE / "details-before-after.png")
    logging.info("已另存并核验%d张，尺寸不变，目标区域外像素完全一致。输出：%s", len(patches), STAGE)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["prepare", "inspect", "apply", "verify"])
    parser.add_argument("--host", default="root@47.100.226.164")
    parser.add_argument("--bind-address", type=ipaddress.ip_address)
    args = parser.parse_args()
    if not re.fullmatch(r"[a-zA-Z0-9_.@-]+", args.host):
        parser.error("主机格式无效")
    STAGE.mkdir(parents=True, exist_ok=True)
    log = ROOT / "logs" / f"character-image-edit-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                        handlers=[logging.FileHandler(log, encoding="utf-8"), logging.StreamHandler()])
    logging.info("ACTION: %s；CWD: %s", args.action, ROOT)
    if args.action == "prepare":
        prepare()
    else:
        patches = [Patch(**item) for item in json.loads((STAGE / "manifest.json").read_text(encoding="utf-8"))]
        with tarfile.open(STAGE / "payload.tar", "w") as package:
            package.add(STAGE / "manifest.json", arcname="manifest.json")
            package.add(ROOT / "scripts/edit_character_images.ts", arcname="edit.ts")
            for patch in patches:
                if not re.fullmatch(r"images/\d{3}\.png", patch.file):
                    raise ValueError("清单文件路径无效")
                package.add(STAGE / patch.file, arcname=patch.file)
        remote = "/var/lib/shanshang/imports/character-image-edit-20261108"
        network = ["-b", str(args.bind_address)] if args.bind_address else []
        ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", *network, args.host]
        subprocess.run([*ssh, f"install -d -m 700 -o shanshang -g shanshang {remote}"],
                       check=True, timeout=30)
        with (STAGE / "payload.tar").open("rb") as payload:
            subprocess.run([*ssh, f"runuser -u shanshang -- tar -xf - -C {remote}"],
                           stdin=payload, check=True, timeout=240)
        command = (f"cd /opt/shanshang/current/server && "
                   f"node --env-file=/etc/shanshang/server.env {remote}/edit.ts {args.action}")
        process = subprocess.Popen([*ssh, command], stdout=subprocess.PIPE,
                                   stderr=subprocess.STDOUT, encoding="utf-8", errors="replace")
        for line in process.stdout:
            logging.info("%s", line.rstrip())
        if process.wait():
            raise RuntimeError(f"远程素材操作失败，请查看 {log}")
    logging.info("EXIT: 0；日志：%s", log)


if __name__ == "__main__":
    main()
