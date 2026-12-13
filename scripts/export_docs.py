"""Export customer guides as UTF-8 BOM with Windows line endings."""
from pathlib import Path
import argparse
import json
import shutil

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument("sources", nargs="*", help="仅导出指定的docs目录Markdown，省略时沿用全量导出")
args = parser.parse_args()
for relative in args.sources or [
    "docs/06-使用说明/体型尺码与顾客付费功能说明.md",
    "docs/06-使用说明/自动充值使用说明.md",
    "docs/06-使用说明/商家后台使用说明.md",
    "docs/04-部署运维/数据库隔离恢复验证.md",
    "docs/04-部署运维/收费上线配置与验收清单.md",
    "docs/04-部署运维/服务器迁移与域名接入说明.md",
    "docs/06-使用说明/参考稿功能上线与测试说明.md",
    "docs/06-使用说明/设备端苹果风格上线与测试说明.md",
    "docs/06-使用说明/设备码保存与广告机绑定说明.md",
    "docs/06-使用说明/广告机现场使用说明.md",
    "docs/06-使用说明/设备穿搭页面调整说明.md",
    "docs/06-使用说明/服装库与试穿画面调整说明.md",
    "docs/06-使用说明/商家订阅效果使用说明.md",
    "docs/06-使用说明/设备试穿参考界面调整说明.md",
    "docs/06-使用说明/首页轮盘与原始头部保护说明.md",
    "docs/06-使用说明/设备体验整批调整与验收说明.md",
    "docs/06-使用说明/实时试穿SDK升级与现场验证说明.md",
    "docs/06-使用说明/设备返回与关机设置说明.md",
    "docs/06-使用说明/连续换衣与自然人像调整说明.md",
    "docs/06-使用说明/试穿参考图与设备监测上线说明.md",
]:
    source = (root / relative).resolve()
    if not source.is_relative_to(root / "docs") or source.suffix != ".md":
        raise ValueError("只允许导出docs目录中的Markdown")
    target = source.with_suffix(".txt")
    text = source.read_text(encoding="utf-8")
    with target.open("w", encoding="utf-8-sig", newline="\r\n") as output:
        output.write(text)
    print(target)

kiosk_output = root.parent / "magicmirror-dual/dist-pack"
version = json.loads((root.parent / "magicmirror-dual/package.json").read_text(encoding="utf-8"))["version"]
if not args.sources and (kiosk_output / f"MagicMirrorDual-Setup-{version}.exe").is_file():
    guide = kiosk_output / "设备绑定与demo商户说明.txt"
    shutil.copyfile(root / "docs/06-使用说明/设备码保存与广告机绑定说明.txt", guide)
    print(guide)
