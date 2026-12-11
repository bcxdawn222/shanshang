"""只读保存公开前端与SDK资料，用于核对换衣连续性。"""
from datetime import datetime
import base64
import hashlib
from http.client import IncompleteRead
import json
import logging
from pathlib import Path
import re
import urllib.error
import urllib.request
import argparse
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parents[1]
BASE = "https://show.wuxianhuanjing.com/"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cached", action="store_true", help="复用本轮已保存的公开资源")
    args = parser.parse_args()
    output = ROOT / "discuss/reference-seamless-20261107"
    output.mkdir(parents=True, exist_ok=True)
    (ROOT / "logs").mkdir(exist_ok=True)
    logging.basicConfig(level=logging.INFO, handlers=[
        logging.FileHandler(ROOT / "logs/research-reference-20261107.log", encoding="utf-8"),
        logging.StreamHandler(),
    ])
    queue = [(BASE, 0)]
    seen: set[str] = set()
    records: list[dict[str, str | int]] = []
    while queue and len(seen) < 35:
        url, depth = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        request = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        name = "index.html" if url == BASE else Path(urlsplit(url).path).name
        if args.cached and (output / name).exists():
            data = (output / name).read_bytes()
        else:
            try:
                with urllib.request.urlopen(request, timeout=35) as response:
                    data = response.read()
            except (urllib.error.HTTPError, IncompleteRead) as error:
                logging.warning("公开资源读取失败，保留其他证据：%s：%s", url, error)
                continue
        (output / name).write_bytes(data)
        records.append({"url": url, "file": name, "bytes": len(data),
                        "sha256": hashlib.sha256(data).hexdigest()})
        text = data.decode("utf-8", errors="replace")
        logging.info("保存 %s %d bytes", name, len(data))
        if url == BASE:
            refs = re.findall(r'(?:src|href)=["\']([^"\']+\.js)["\']', text)
        else:
            refs = re.findall(r'["\'`]((?:\./)?[\w-]+\.js)["\'`]', text)
        for ref in refs if depth < 2 else []:
            target = urljoin(url, ref)
            if urlsplit(target).netloc == urlsplit(BASE).netloc and target not in seen:
                queue.append((target, depth + 1))
    (output / "sources.json").write_text(json.dumps({
        "checkedAt": datetime.now().isoformat(), "sources": records,
        "scope": "仅公开HTML及其引用脚本，未登录，未创建生成会话",
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    for record in records:
        if not str(record["file"]).endswith(".js"):
            continue
        source = output / str(record["file"])
        text = source.read_text(encoding="utf-8")
        table = re.search(r"function a0\(\)\{(?:const|var|let) \w+=(\[[^\]]+\]);", text)
        offset = re.search(r"function a1\(\w+,\w+\)\{\w+=\w+-(0x[0-9a-f]+);", text)
        if not table or not offset:
            continue
        values = re.findall(r"'([a-zA-Z0-9+/=]+)'", table.group(1))
        alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/="
        standard = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/="
        translation = str.maketrans(alphabet, standard)
        decoded = []
        for value in values:
            encoded = value.translate(translation)
            decoded.append(base64.b64decode(encoded + "=" * (-len(encoded) % 4)).decode("utf-8"))
        start = int(offset.group(1), 16)
        replaced = re.sub(r"\ba1\((0x[0-9a-f]+)\)",
                          lambda m: json.dumps(decoded[int(m.group(1), 16) - start],
                                               ensure_ascii=False), text)
        destination = source.with_suffix(".decoded.js")
        destination.write_text(replaced, encoding="utf-8")
        logging.info("静态还原字符串 %s，共%d项，未执行网站代码", destination.name, len(values))
    logging.info("公开源码保存目录 %s", output)


if __name__ == "__main__":
    main()
