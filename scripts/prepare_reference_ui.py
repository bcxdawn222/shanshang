"""从用户参考图提取轮盘材质与按钮，保留实物高光，不以代码重绘。"""
from pathlib import Path
import argparse
import io
import logging
import tarfile
import urllib.request

import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("wheel", type=Path)
    parser.add_argument("button", type=Path)
    parser.add_argument("--icons", action="store_true", help="提取Tabler官方十二星座图标")
    args = parser.parse_args()
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(logs / "prepare-reference-ui.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    target = ROOT / "apps/device/src/assets/reference-ui"
    target.mkdir(exist_ok=True)
    with Image.open(args.wheel) as image:
        source = np.array(image.convert("RGB"))
    if source.shape[:2] != (2048, 1152):
        raise ValueError("轮盘参考图需要1152x2048")
    # 原图椭圆恢复为正视圆盘；展示时恢复原图比例，旋转期间不会变形。
    yy, xx = np.mgrid[:1152, :1152].astype(np.float32)
    normalized = cv2.remap(source, xx, 910 + (yy - 576) * (609 / 524), cv2.INTER_CUBIC)
    radius = np.hypot(xx - 576, yy - 576)
    rim = np.dstack((normalized, np.uint8(np.clip(np.minimum(
        (radius - 443) * 2, (527 - radius) * 2), 0, 1) * 255)))
    Image.fromarray(rim).save(target / "wheel-rim.webp", lossless=True)
    hub = np.dstack((normalized, np.uint8(np.clip((71 - radius) * 2, 0, 1) * 255)))
    Image.fromarray(hub).save(target / "wheel-hub.webp", lossless=True)
    # 用户要求替换轮盘全部内容；局部修复原图印刷字，保留原扇区材质。
    median = cv2.medianBlur(normalized, 41)
    difference = np.max(np.abs(normalized.astype(np.int16) - median.astype(np.int16)), axis=2)
    ink = np.uint8((difference > 22) & (radius < 438) & (radius > 79)) * 255
    ink = cv2.dilate(ink, np.ones((7, 7), np.uint8))
    repaired = cv2.inpaint(normalized, ink, 7, cv2.INPAINT_TELEA)
    # 参考图扇区数量不准确，按十二等分重排真实扇区材质。
    angle = np.mod(np.arctan2(yy - 576, xx - 576) + np.pi / 2, 2 * np.pi)
    position = angle / (np.pi / 6)
    centers = np.array([12, 38, 62, 90, 117, 143, 167, 193, 219, 270, 297, 323])
    sample_angle = np.deg2rad(centers[np.minimum(position.astype(int), 11)]
                             + (position % 1 - .5) * 23) - np.pi / 2
    material = cv2.remap(repaired, (576 + radius * np.cos(sample_angle)).astype(np.float32),
                         (576 + radius * np.sin(sample_angle)).astype(np.float32), cv2.INTER_CUBIC)
    disk = np.dstack((material, np.uint8(np.clip((445 - radius) * 2, 0, 1) * 255)))
    Image.fromarray(disk).save(target / "wheel-face.webp", quality=95)
    pointer = source[185:301, 528:631].copy()
    py, px = np.mgrid[:pointer.shape[0], :pointer.shape[1]]
    inside = (py >= 3) & (px >= 51 - py * .43) & (px <= 51 + py * .43)
    Image.fromarray(np.dstack((pointer, np.uint8(inside) * 255))).save(
        target / "wheel-pointer.webp", lossless=True)
    with Image.open(args.button) as image:
        original = np.array(image.convert("RGB"))[42:97, 98:379].copy()
    # 清除原按钮标签，由真实按钮文本承载动态文案；边框与表面保留原像素。
    button_mask = np.zeros(original.shape[:2], np.uint8)
    button_mask[12:42, 90:195] = 255
    surface = cv2.inpaint(original, button_mask, 8, cv2.INPAINT_TELEA)
    red = cv2.cvtColor(surface, cv2.COLOR_RGB2HSV)
    red[:, :, 0] = (red[:, :, 0].astype(np.int16) + 67) % 180
    Image.fromarray(cv2.cvtColor(red, cv2.COLOR_HSV2RGB)).save(target / "button-danger.webp", quality=98)
    Image.fromarray(surface).save(target / "button-blue.webp", quality=98)
    if args.icons:
        url = "https://registry.npmjs.org/@tabler/icons/-/icons-3.35.0.tgz"
        with urllib.request.urlopen(url, timeout=45) as response:
            package_bytes = response.read()
        names = ("capricorn", "aquarius", "pisces", "aries", "taurus", "gemini",
                 "cancer", "leo", "virgo", "libra", "scorpio", "sagittarius")
        with tarfile.open(fileobj=io.BytesIO(package_bytes), mode="r:gz") as package:
            for name in names:
                member = package.getmember(f"package/icons/outline/zodiac-{name}.svg")
                icon = package.extractfile(member)
                if icon is None:
                    raise ValueError(f"官方图标缺失: {name}")
                (target / f"zodiac-{name}.svg").write_bytes(icon.read())
            license_data = package.extractfile("package/LICENSE")
            if license_data is None:
                raise ValueError("Tabler授权文件缺失")
            (target / "TABLER-LICENSE.txt").write_bytes(license_data.read())
    for file in sorted(target.iterdir()):
        logging.info("%s: %s bytes", file, file.stat().st_size)


if __name__ == "__main__":
    main()
