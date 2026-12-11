"""将同尺寸源图与设备实拍截图组合，另输出轮盘和按钮细节。"""
from pathlib import Path
import argparse
import json
import logging

from PIL import Image, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("reference", type=Path)
    parser.add_argument("--online", action="store_true")
    args = parser.parse_args()
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(logs / "compare-reference-ui.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    folder = ROOT / "discuss/home-covers-navigation/screens" / ("online" if args.online else "local-build")
    with Image.open(args.reference) as image:
        reference = image.convert("RGB")
    with Image.open(folder / "wheel-initial-1152.png") as image:
        implementation = image.convert("RGB")
    if reference.size != implementation.size:
        raise ValueError("源图与实拍视口尺寸不一致")
    w, h = reference.size
    board = Image.new("RGB", (w * 2, h + 36), "#eeeeee")
    draw = ImageDraw.Draw(board)
    draw.text((16, 10), "REFERENCE / 1152 x 2048", fill="#222222")
    draw.text((w + 16, 10), "IMPLEMENTATION / 1152 x 2048", fill="#222222")
    board.paste(reference, (0, 36))
    board.paste(implementation, (w, 36))
    board.save(folder / "comparison-full.jpg", quality=94)
    regions = json.loads((folder / "wheel-regions.json").read_text(encoding="utf-8"))
    def region(name: str) -> Image.Image:
        r = regions[name]
        return implementation.crop((round(r["x"]), round(r["y"]),
                                    round(r["x"] + r["width"]), round(r["y"] + r["height"])))
    details = Image.new("RGB", (1600, 1200), "white")
    details.paste(ImageOps.contain(reference.crop((35, 185, 1115, 1530)), (780, 980)), (0, 0))
    details.paste(ImageOps.contain(region("canvas"), (780, 980)), (810, 0))
    details.paste(ImageOps.contain(reference.crop((355, 1640, 815, 1730)), (700, 130)), (40, 1030))
    details.paste(ImageOps.contain(region("button"), (700, 130)), (850, 1030))
    details.save(folder / "comparison-details.jpg", quality=94)
    logging.info("全图: %s", folder / "comparison-full.jpg")
    logging.info("细节: %s", folder / "comparison-details.jpg")


if __name__ == "__main__":
    main()
