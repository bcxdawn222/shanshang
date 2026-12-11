"""只读保存试穿保真研究的一手资料，不连接生成服务。"""
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import base64
import hashlib
import json
import logging
from pathlib import Path
import shutil
import subprocess
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "discuss/tryon-preservation-20261107"


@dataclass(frozen=True)
class Source:
    name: str
    url: str
    repository: str = ""
    path: str = ""
    channel: str = ""


@dataclass(frozen=True)
class Evidence:
    file: str
    url: str
    fetched_at: str
    sha256: str
    bytes: int
    method: str


SOURCES = (
    Source("decart-vton.md",
           "https://docs.platform.decart.ai/models/realtime/virtual-try-on.md"),
    Source("decart-prompting.md",
           "https://docs.platform.decart.ai/models/realtime/vton-3.5-prompting.md"),
    Source("decart-streaming.md",
           "https://docs.platform.decart.ai/models/realtime/streaming-best-practices.md"),
    Source("rtv-readme.md", "https://github.com/ZaiqiangWu/RTV",
           "ZaiqiangWu/RTV", "README.md"),
    Source("rtv-training.md",
           "https://github.com/ZaiqiangWu/RTV/blob/main/training_instructions.md",
           "ZaiqiangWu/RTV", "training_instructions.md"),
    Source("rtv-license.txt", "https://github.com/ZaiqiangWu/RTV/blob/main/LICENSE",
           "ZaiqiangWu/RTV", "LICENSE"),
    Source("fashn-readme.md", "https://github.com/fashn-AI/fashn-vton-1.5",
           "fashn-AI/fashn-vton-1.5", "README.md"),
    Source("fashn-license.txt", "https://github.com/fashn-AI/fashn-vton-1.5/blob/main/LICENSE",
           "fashn-AI/fashn-vton-1.5", "LICENSE"),
    Source("fashn-pipeline.py",
           "https://github.com/fashn-AI/fashn-vton-1.5/blob/main/src/fashn_vton/pipeline.py",
           "fashn-AI/fashn-vton-1.5", "src/fashn_vton/pipeline.py"),
    Source("fashn-parser-readme.md", "https://github.com/fashn-AI/fashn-human-parser",
           "fashn-AI/fashn-human-parser", "README.md"),
    Source("segformer-license.txt", "https://github.com/NVlabs/SegFormer/blob/master/LICENSE",
           "NVlabs/SegFormer", "LICENSE"),
    Source("fashn-research.md", "https://fashn.ai/research/vton-1-5", channel="web"),
    Source("catv2ton-readme.md", "https://github.com/Zheng-Chong/CatV2TON",
           "Zheng-Chong/CatV2TON", "README.md"),
    Source("dmvton-readme.md", "https://github.com/KiseKloset/DM-VTON",
           "KiseKloset/DM-VTON", "README.md"),
)


def fetch(source: Source) -> tuple[bytes, str, str]:
    if source.repository:
        endpoint = f"repos/{source.repository}/contents/{source.path}"
        result = subprocess.run(
            ["gh", "api", endpoint], capture_output=True, check=True, timeout=45,
        )
        raw = json.loads(result.stdout)
        if not isinstance(raw, dict) or not isinstance(raw.get("content"), str):
            raise ValueError(f"GitHub未返回文件内容: {source.url}")
        if raw.get("encoding") != "base64":
            raise ValueError(f"GitHub文件编码不支持: {source.url}")
        url = raw.get("html_url")
        if not isinstance(url, str):
            raise ValueError("GitHub缺少原始文件URL")
        return base64.b64decode(raw["content"]), url, "GitHub contents API"
    if source.channel:
        executable = shutil.which("agent-reach")
        if not executable:
            raise RuntimeError("找不到已安装的agent-reach")
        result = subprocess.run(
            [executable, source.channel, "read", source.url],
            capture_output=True, check=True, timeout=90,
        )
        raw = json.loads(result.stdout)
        if not isinstance(raw, dict) or raw.get("ok") is not True:
            raise ValueError(f"公开网页读取失败: {source.url}")
        items = raw.get("items")
        if not isinstance(items, list):
            raise ValueError("公开网页返回缺少items")
        texts: list[str] = []
        for item in items:
            if isinstance(item, dict) and isinstance(item.get("text"), str):
                texts.append(item["text"])
        if not texts:
            raise ValueError("公开网页返回没有正文")
        return "\n\n".join(texts).encode("utf-8"), source.url, "Agent Reach web read"
    request = Request(source.url, headers={"User-Agent": "ShanshangResearch/1.0"})
    with urlopen(request, timeout=35) as response:
        return response.read(), response.url, "公开官方Markdown HTTP"


def main() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    log = logs / f"research-tryon-preservation-{datetime.now():%Y%m%d-%H%M%S}.log"
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(log, encoding="utf-8"), logging.StreamHandler(),
    ])
    records: list[Evidence] = []
    failed: list[str] = []
    for source in SOURCES:
        try:
            data, url, method = fetch(source)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            logging.error("资料未取得: %s: %s", source.url, error)
            failed.append(source.url)
            continue
        (OUTPUT / source.name).write_bytes(data)
        records.append(Evidence(
            source.name, url, datetime.now(timezone.utc).isoformat(),
            hashlib.sha256(data).hexdigest(), len(data), method,
        ))
        logging.info("保存 %s: %d bytes", source.name, len(data))
    for relative in (
        "apps/device/src/views/xmaxSession.ts", "apps/device/src/views/tryonCamera.ts",
        "apps/device/src/views/videoFrame.ts", "apps/device/src/views/tryon.js",
        "apps/device/node_modules/@xmaxai/web-sdk/dist/index.d.ts",
    ):
        source_path = ROOT / relative
        data = source_path.read_bytes()
        name = f"local-{source_path.name}"
        (OUTPUT / name).write_bytes(data)
        records.append(Evidence(
            name, str(source_path), datetime.now(timezone.utc).isoformat(),
            hashlib.sha256(data).hexdigest(), len(data), "本机现有源码只读快照",
        ))
    manifest = {
        "scope": "只读公开一手资料；未生成、未付费、未部署",
        "sources": [asdict(record) for record in records],
        "unavailable": failed,
    }
    (OUTPUT / "sources.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8",
    )
    logging.info("证据目录: %s; 成功%d; 未取得%d", OUTPUT, len(records), len(failed))
    logging.info("执行日志: %s", log)
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
