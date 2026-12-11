"""Remove generated screenshots and upload fixtures from UI regression runs."""

from pathlib import Path
import argparse
from datetime import datetime
import logging
import shutil
import stat


ROOT = Path(__file__).resolve().parents[1]
TARGETS = (
    "discuss/auto-recharge/screens",
    "discuss/fit-commerce-characters/screens",
    "discuss/merchant-ui/screens",
    "discuss/outfit-display-ui/screens/local",
    "discuss/outfit-display-ui/screens/online",
    "discuss/ui-ux-review",
    "spec/changes/role-switch-folder-upload/screens",
    "logs/role-upload-fixtures",
    "logs/character-ads",
    "logs/preview-data",
)
LOG_GLOB_TARGETS = (
    "release-migration-test-*",
)


def is_reparse_or_symlink(path: Path) -> bool:
    if path.is_symlink():
        return True
    try:
        attrs = getattr(path.lstat(), "st_file_attributes", 0)
    except OSError:
        return False
    return bool(attrs & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def safe_remove(target: Path, root: Path, *, expected_parent: Path | None = None) -> bool:
    """Safely remove a file or directory strictly contained within root, rejecting symlinks/reparse points."""
    root = root.resolve()
    try:
        rel = target.relative_to(root)
    except ValueError as err:
        raise RuntimeError(f"拒绝清理项目目录外路径: {target}") from err
    if not rel.parts:
        raise RuntimeError(f"拒绝清理项目根目录: {target}")
    cursor = root
    for part in rel.parts:
        cursor = cursor / part
        if is_reparse_or_symlink(cursor):
            raise RuntimeError(f"拒绝清理符号链接或重解析点路径: {cursor}")
    if not target.exists():
        return False
    resolved = target.resolve()
    if resolved == root or root not in resolved.parents:
        raise RuntimeError(f"拒绝清理项目目录外路径: {target}")
    if expected_parent is not None and resolved.parent != expected_parent.resolve():
        raise RuntimeError(f"拒绝清理非目标父目录路径: {target}")
    if target.is_dir():
        shutil.rmtree(target)
    else:
        target.unlink()
    return True


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--experience", action="store_true")
    parser.add_argument("--tryon", action="store_true")
    args = parser.parse_args()
    root = ROOT.resolve()
    logs = root / "logs"

    if args.tryon or args.experience:
        logs.mkdir(exist_ok=True)
        tag = "tryon-experience" if (args.tryon and args.experience) else ("tryon" if args.tryon else "experience")
        logging.basicConfig(level=logging.INFO, handlers=[
            logging.StreamHandler(),
            logging.FileHandler(logs / f"clean-{tag}-{datetime.now():%Y%m%d-%H%M%S}.log", encoding="utf-8"),
        ])
        if args.tryon:
            for relative in (
                "discuss/tryon-reference-refresh/screens/local",
                "discuss/tryon-reference-refresh/screens/local-build",
                "discuss/shanshang-device-experience-refresh/screens/real-sdk-local-visible.png",
            ):
                target = root / relative
                if safe_remove(target, root):
                    logging.info("已清理生成的试穿测试素材: %s", target)
        if args.experience:
            for target in logs.glob("experience-import-*"):
                if safe_remove(target, root, expected_parent=logs):
                    logging.info("已清理本轮临时上传目录: %s", target)
            for name in ("device-performance-export-1440.json", "device-performance-export-390.json"):
                target = logs / name
                if safe_remove(target, root, expected_parent=logs):
                    logging.info("已清理设备监测回归导出的模拟数据: %s", target)
            logging.info("本轮临时上传目录清理完成；保留正式测试、截图、日志与原素材")
        return 0

    for relative in TARGETS:
        target = root / relative
        if safe_remove(target, root):
            print(f"已清理: {target}")
    if logs.is_dir():
        for pattern in LOG_GLOB_TARGETS:
            for target in logs.glob(pattern):
                if safe_remove(target, root, expected_parent=logs):
                    print(f"已清理: {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
