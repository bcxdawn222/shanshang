"""部署脚本离线回归入口；所有发布目录和网络调用均隔离。"""
from contextlib import ExitStack
from email.message import Message
import io
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import deploy_admin

ROOT = Path(__file__).resolve().parents[1]
BASH = shutil.which("bash")
if os.name == "nt":
    BASH = shutil.which("bash", path=r"C:\Program Files\Git\bin")
RUN = subprocess.run


class DeploymentTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="deploy-admin-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.dist = self.root / "apps/device/dist"
        (self.dist / "assets").mkdir(parents=True)
        (self.dist / "assets/main.js").write_text("export {};", encoding="utf-8")
        (self.dist / "assets/main.css").write_text("body {}", encoding="utf-8")
        (self.dist / "assets/main.png").write_bytes(b"image")
        self.html = b'<script src="/mc/assets/main.js"></script>'
        (self.dist / "index.html").write_bytes(self.html)
        nginx = self.root / "deploy/nginx"
        nginx.mkdir(parents=True)
        self.fragment = (ROOT / "deploy/nginx/head-runtime.conf").read_text(encoding="utf-8")
        (nginx / "head-runtime.conf").write_text(self.fragment, encoding="utf-8")
        self.commands: list[list[str]] = []
        self.shells: list[str] = []
        self.urls: list[str] = []
        self.public_error = ""
        self.preflight_error = False
        self.site = "device"

    def invoke(self) -> None:
        def command(argv: list[str], **kwargs: object) -> subprocess.CompletedProcess:
            self.commands.append(argv)
            if argv[-1] == "readlink -f /opt/shanshang/current":
                return subprocess.CompletedProcess(argv, 0, "/opt/shanshang/releases/old\n", "")
            if argv[-1] == "bash -s":
                self.shells.append(kwargs["input"].decode("utf-8"))
            return subprocess.CompletedProcess(argv, 0, b"ok", b"")

        def open_url(url: str, **kwargs: object) -> io.BytesIO:
            self.urls.append(url)
            if self.preflight_error or (self.shells and self.public_error == "network"):
                raise OSError("public network failed")
            if self.shells and self.public_error == "asset" and url.endswith(".js"):
                raise OSError("entry asset failed")
            response = io.BytesIO(b"different" if self.shells and self.public_error == "index" else self.html)
            response.status = 200
            response.headers = Message()
            response.headers["Content-Type"] = "text/html"
            return response

        with ExitStack() as stack:
            stack.enter_context(patch.object(deploy_admin, "ROOT", self.root))
            stack.enter_context(patch.object(sys, "argv", [
                "deploy_admin.py", "offline.invalid", "--expected-release", "old", "--site", self.site,
            ]))
            stack.enter_context(patch.object(deploy_admin.subprocess, "run", side_effect=command))
            stack.enter_context(patch.object(deploy_admin.urllib.request, "urlopen", side_effect=open_url))
            stack.enter_context(patch.object(deploy_admin.logging, "basicConfig"))
            stack.enter_context(patch.object(deploy_admin.logging, "FileHandler"))
            deploy_admin.main()

    def test_wrong_or_empty_entry_base_fails_before_ssh(self) -> None:
        for html in (
            b'<script src="/assets/main.js"></script>',
            b'<link rel="icon" href="/mc/favicon.png">',
            b'<script src="/mc/assets/main.png"></script>',
            b'<script src="/assets/main.js"></script><link rel="stylesheet" href="/mc/assets/main.css">',
        ):
            with self.subTest(html=html):
                self.commands.clear()
                self.html = html
                (self.dist / "index.html").write_bytes(html)
                with self.assertRaisesRegex(RuntimeError, "entry|base"):
                    self.invoke()
                self.assertEqual(self.commands, [])

    def test_single_quoted_entries_are_verified(self) -> None:
        self.html = b"<SCRIPT src='/mc/assets/main.js'></SCRIPT><link rel='stylesheet' href='/mc/assets/main.css'>"
        (self.dist / "index.html").write_bytes(self.html)
        self.invoke()
        self.assertIn("http://offline.invalid/mc/assets/main.js", self.urls)
        self.assertIn("http://offline.invalid/mc/assets/main.css", self.urls)
        self.assertEqual(len(self.shells), 1)

    def test_icon_remains_in_public_verification(self) -> None:
        self.html += b'<link rel="icon" href="/mc/favicon.png">'
        (self.dist / "index.html").write_bytes(self.html)
        self.invoke()
        self.assertIn("http://offline.invalid/mc/favicon.png", self.urls)

    def test_admin_uses_its_own_base(self) -> None:
        admin = self.root / "apps/admin/dist"
        admin.mkdir(parents=True)
        (admin / "main.js").write_text("export {};", encoding="utf-8")
        self.site = "admin"
        for base in ("/mc/", "/sl/admin/"):
            with self.subTest(base=base):
                self.commands.clear()
                self.html = f'<script src="{base}main.js"></script>'.encode()
                (admin / "index.html").write_bytes(self.html)
                if base == "/mc/":
                    with self.assertRaisesRegex(RuntimeError, "base"):
                        self.invoke()
                    self.assertEqual(self.commands, [])
                else:
                    self.invoke()
                    self.assertIn("http://offline.invalid/sl/admin/main.js", self.urls)

    def test_runtime_without_gzip_fails_before_ssh(self) -> None:
        (self.dist / "head-runtime").mkdir()
        with self.assertRaisesRegex(RuntimeError, "gzip|\\.gz"):
            self.invoke()
        self.assertEqual(self.commands, [])

    def test_public_failures_send_conditional_recovery(self) -> None:
        for failure in ("index", "network", "asset"):
            with self.subTest(failure=failure):
                self.shells.clear()
                self.public_error = failure
                with self.assertRaises((RuntimeError, OSError)):
                    self.invoke()
                self.assertEqual(len(self.shells), 2)
                self.assertIn("readlink -f /opt/shanshang/current", self.shells[1])
                self.assertIn("nginx_backup", self.shells[1])

    def test_failed_public_preflight_prevents_upload(self) -> None:
        self.preflight_error = True
        with self.assertRaisesRegex(RuntimeError, "公网资源读取失败"):
            self.invoke()
        self.assertEqual(self.shells, [])
        self.assertFalse(any(command[0] == 'scp' for command in self.commands))

    def sandbox(self, script: str, setup: str = "") -> tuple[subprocess.CompletedProcess, Path]:
        if not BASH:
            self.fail("Git Bash or Bash is required for isolated deployment regression tests")
        platform = self.root / "sandbox/opt"
        config_dir = self.root / "sandbox/nginx"
        releases = platform / "releases"
        (releases / "old/device").mkdir(parents=True)
        (releases / "old/device/index.html").write_bytes(b"old")
        (releases / "newer").mkdir()
        config_dir.mkdir()
        config = config_dir / "shanshang-locations.conf"
        config.write_text("before\n", encoding="utf-8")

        def shell_path(path: Path) -> str:
            value = path.as_posix()
            return f"/{value[0].lower()}{value[2:]}" if os.name == "nt" else value

        opt = shell_path(platform)
        nginx = shell_path(config_dir)
        release = re.search(r"(?m)^release='([^']+)'", script).group(1).replace("/opt/shanshang", opt)
        script = script.replace("/opt/shanshang", opt).replace("/etc/nginx", nginx)
        # Git Bash 使用 POSIX 路径，Windows Python 读取配置时使用本机绝对路径。
        script = script.replace(f"Path('{nginx}/shanshang-locations.conf')", f"Path('{config.as_posix()}')")
        archives = list((self.root / "deploy/out").glob("*.tar.gz"))
        script = re.sub(r"/tmp/device-[a-zA-Z0-9.-]+\.tar\.gz", shell_path(archives[-1]), script)
        script = script.replace('python3 - "$release/head-runtime-nginx.conf"',
                                'python3 - "$(cygpath -m "$release/head-runtime-nginx.conf")"'
                                if os.name == "nt" else 'python3 - "$release/head-runtime-nginx.conf"')
        # Windows 当前没有创建符号链接权限，仅模拟链接；其余 Bash 命令真实执行。
        links = """
ln() {
  if test "$1" = -s && test -e "$3"; then return 1; fi
  printf '%s\\n' "$2" > "$3"
}
readlink() { test -f "$2" && cat "$2"; }
""" if os.name == "nt" else ""
        prelude = f"""
set -eu
{links}
ln -s '{opt}/releases/old' '{opt}/current'
nginx() {{ return 0; }}
systemctl() {{ printf '%s\\n' "$*" >> '{nginx}/calls'; }}
curl() {{ return 0; }}
python3() {{ '{shell_path(Path(sys.executable))}' "$@"; }}
{setup.replace('@OPT@', opt).replace('@NGINX@', nginx).replace('@RELEASE@', release)}
"""
        result = RUN([BASH, "-c", prelude + script], capture_output=True, text=True,
                     encoding="utf-8", timeout=20)
        return result, platform

    def assert_current(self, platform: Path, version: str) -> None:
        if os.name == "nt":
            self.assertTrue((platform / "current").read_text().strip().endswith(f"/releases/{version}"))
        else:
            self.assertEqual((platform / "current").resolve(), platform / f"releases/{version}")

    def test_marked_nginx_fragment_is_replaced(self) -> None:
        runtime = self.dist / "head-runtime"
        runtime.mkdir()
        (runtime / "vision_wasm_module_internal.wasm.gz").write_bytes(b"compressed")
        self.invoke()
        result, _ = self.sandbox(self.shells[0], """
printf 'prefix\\n# BEGIN SHANSHANG HEAD RUNTIME\\nstale\\n# END SHANSHANG HEAD RUNTIME\\nsuffix\\n' > '@NGINX@/shanshang-locations.conf'
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        config = (self.root / "sandbox/nginx/shanshang-locations.conf").read_text(encoding="utf-8")
        self.assertNotIn("stale", config)
        self.assertIn(self.fragment.strip(), config)
        self.assertTrue(config.startswith("prefix\n"))
        self.assertTrue(config.endswith("suffix\n"))
        self.assertEqual(config.count("# BEGIN SHANSHANG HEAD RUNTIME"), 1)

    def test_failed_activation_does_not_break_recovery_link(self) -> None:
        self.public_error = "index"
        with self.assertRaises(RuntimeError):
            self.invoke()
        self.assertEqual(len(self.shells), 2)
        recovery = self.shells[1]
        result, platform = self.sandbox(recovery, """
mkdir -p '@RELEASE@'
ln -sfn '@RELEASE@' '@OPT@/current'
ln -s '@RELEASE@' '@OPT@/current.role-upload'
printf backup > '@NGINX@/shanshang-locations.conf.'$(basename '@RELEASE@')'.bak'
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_current(platform, "old")
        self.assertEqual((self.root / "sandbox/nginx/shanshang-locations.conf").read_text(), "backup")

    def test_recovery_preserves_newer_release_and_config(self) -> None:
        self.public_error = "index"
        with self.assertRaises(RuntimeError):
            self.invoke()
        self.assertEqual(len(self.shells), 2)
        result, platform = self.sandbox(self.shells[1], """
ln -sfn '@OPT@/releases/newer' '@OPT@/current'
printf newer > '@NGINX@/shanshang-locations.conf'
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_current(platform, "newer")
        self.assertEqual((self.root / "sandbox/nginx/shanshang-locations.conf").read_text(), "newer")
        self.assertFalse((self.root / "sandbox/nginx/calls").exists())

    def test_failed_mv_keeps_previous_config(self) -> None:
        runtime = self.dist / "head-runtime"
        runtime.mkdir()
        (runtime / "vision_wasm_module_internal.wasm.gz").write_bytes(b"compressed")
        self.invoke()
        result, platform = self.sandbox(self.shells[0], """
mv() { return 17; }
""")
        self.assertNotEqual(result.returncode, 0)
        self.assert_current(platform, "old")
        self.assertEqual((self.root / "sandbox/nginx/shanshang-locations.conf").read_text(), "before\n")
        self.assertFalse((self.root / "sandbox/nginx/calls").exists())

    def test_remote_health_failure_restores_config_and_release(self) -> None:
        runtime = self.dist / "head-runtime"
        runtime.mkdir()
        (runtime / "vision_wasm_module_internal.wasm.gz").write_bytes(b"compressed")
        self.invoke()
        result, platform = self.sandbox(self.shells[0], "curl() { return 22; }")
        self.assertEqual(result.returncode, 22, result.stderr)
        self.assert_current(platform, "old")
        self.assertEqual((self.root / "sandbox/nginx/shanshang-locations.conf").read_text(), "before\n")
        self.assertIn("previous release restored", result.stderr)


if __name__ == "__main__":
    (ROOT / "logs").mkdir(exist_ok=True)
    log_path = ROOT / "logs/test-deploy-admin.log"
    logging.basicConfig(level=logging.INFO, handlers=[logging.FileHandler(log_path, encoding="utf-8")])
    with log_path.open("a", encoding="utf-8") as output:
        result = unittest.TextTestRunner(stream=output, verbosity=2).run(
            unittest.defaultTestLoader.loadTestsFromTestCase(DeploymentTests))
    print(f"Deployment regression: {result.testsRun} tests; failures={len(result.failures)}; errors={len(result.errors)}")
    print(log_path)
    sys.exit(not result.wasSuccessful())
