"""Import six requested reference images through the existing garment APIs."""
import argparse
from datetime import datetime
import logging
from pathlib import Path
import re
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host")
    parser.add_argument("--local", action="store_true")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    if args.local == bool(args.host):
        parser.error("Choose --local or --host")
    if args.host and not re.fullmatch(r"[A-Za-z0-9_.@-]+", args.host):
        parser.error("Invalid SSH host")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    log_path = logs / f"import-demo-{stamp}.log"
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                        handlers=[logging.FileHandler(log_path, encoding="utf-8"), logging.StreamHandler()])

    def run(command: list[str], data: bytes | None = None) -> None:
        result = subprocess.run(command, input=data, cwd=ROOT, capture_output=True)
        for output in (result.stdout, result.stderr):
            if output:
                logging.info("%s", output.decode("utf-8", errors="replace").strip())
        result.check_returncode()

    script = ROOT / "scripts/import_demo_garments.mjs"
    manifest = ROOT / "apps/device/src/demoGarments.js"
    if args.local:
        run(["node", str(script), "--local", *(["--apply"] if args.apply else [])])
    else:
        output = ROOT / "deploy/out"
        output.mkdir(exist_ok=True)
        archive = output / f"demo-garments-{stamp}.tar.gz"
        with tarfile.open(archive, "w:gz") as package:
            package.add(script, arcname="import_demo_garments.mjs")
            package.add(manifest, arcname="demoGarments.js")
            for image in sorted((ROOT / "apps/device/src/assets/demo-home").glob("*.jpg")):
                package.add(image, arcname=f"images/{image.name}")
        remote = f"/tmp/shanshang-demo-{stamp}"
        ssh = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15", args.host]
        run([*ssh, f"install -d -o shanshang -g shanshang -m 750 {remote}"])
        run(["scp", "-o", "BatchMode=yes", str(archive), f"{args.host}:{remote}/source.tar.gz"])
        flags = ',"--apply"' if args.apply else ""
        launcher = (
            'import {spawnSync} from "node:child_process";'
            f'const result=spawnSync("runuser",["-u","shanshang","--preserve-environment","--",'
            f'"node","{remote}/import_demo_garments.mjs"{flags}],{{stdio:"inherit",env:process.env}});'
            'process.exit(result.status??1);'
        )
        shell = f"""set -eu
tar -xzf {remote}/source.tar.gz -C {remote}
node --env-file=/etc/shanshang/server.env --input-type=module -e '{launcher}'
"""
        run([*ssh, "bash -s"], shell.encode("utf-8"))
    logging.info("Log: %s", log_path)


if __name__ == "__main__":
    main()
