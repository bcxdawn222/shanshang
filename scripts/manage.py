"""Local run, test and build entry points with file logs."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
from datetime import datetime
from process_control import start, stop

ROOT = Path(__file__).resolve().parents[1]
LOGS = ROOT / "logs"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["original-browser", "original-preview", "test", "build", "server", "admin", "device", "preview", "stop", "deps", "typecheck", "ui-check", "consumer-ui-check", "experience-ui-check", "video-ui-check", "role-ui-check", "merchant-ui-check", "reference-ui-check", "online-ui-check", "device-ui-check", "home-entry-check", "outfit-ui-check", "tryon-display-check", "tryon-reference-check", "subscription-ui-check", "exposure-ui-check", "scope-ui-check", "demo-live-ui-check", "kiosk-ipc-check", "download-ui-check", "identity-check", "billing-audit", "lifecycle-audit", "security-frontend-check", "security-ui-check", "ai-guard-check", "voice-agent-check", "voice-ui-check", "android-test", "android-build", "android-release", "export-docs"])
    parser.add_argument("targets", nargs="*")
    parser.add_argument("--port", type=int)
    parser.add_argument("--background", action="store_true")
    parser.add_argument("--pid", type=int)
    args = parser.parse_args()
    LOGS.mkdir(exist_ok=True)
    env = os.environ.copy()
    env["LOG_DIR"] = str(LOGS)
    if not env.get("PLAYWRIGHT_MODULE_PATH"):
        bundled_playwright = Path.home() / ".cache" / "codex-runtimes" / "codex-primary-runtime" / "dependencies" / "node" / "node_modules" / "playwright" / "index.mjs"
        if bundled_playwright.is_file():
            env["PLAYWRIGHT_MODULE_PATH"] = str(bundled_playwright)
    if args.action == "stop":
        if len(args.targets) != 1 or args.targets[0] not in ("server", "admin", "device", "preview", "original-preview", "original-browser", "home-entry-check", "consumer-ui-check"):
            parser.error("stop target: server, admin, device, preview, home-entry-check, consumer-ui-check")
        stop(ROOT, LOGS, args.targets[0], args.pid)
        return 0
    if args.background:
        if args.action not in ("server", "admin", "device", "preview", "original-preview", "original-browser"):
            parser.error("--background only supports server, admin, device, preview")
        start(ROOT, LOGS, args.action, args.port, env)
        return 0
    node_actions_not_needed = ("original-preview", "android-test", "android-build", "android-release", "export-docs")
    node = shutil.which("node")
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if args.action not in node_actions_not_needed and (not node or not npm):
        parser.error("Node.js and npm are required")
    if args.action == "original-browser":
        commands = [(ROOT, [node, "scripts/capture_original_preview.mjs" if args.targets == ["capture"] else "scripts/open_original_preview.mjs"])]
    elif args.action == "original-preview":
        commands = [(ROOT, [sys.executable, str(ROOT / "scripts/preview_original.py"), "--port", str(args.port or 18320)])]
    elif args.action in ("android-test", "android-build", "android-release"):
        if args.targets:
            parser.error(f"{args.action} does not accept extra targets: {' '.join(args.targets)}")
        jdk17 = Path(r"C:\Program Files\Java\jdk-17") if os.name == "nt" else None
        if jdk17 and jdk17.is_dir():
            env["JAVA_HOME"] = str(jdk17)
            env["PATH"] = f"{jdk17 / 'bin'}{os.pathsep}{env.get('PATH', '')}"
        if not env.get("ANDROID_HOME"):
            sdk = Path.home() / "AppData/Local/Android/Sdk" if os.name == "nt" else Path.home() / "Android/Sdk"
            if sdk.is_dir():
                env["ANDROID_HOME"] = str(sdk)
                env["ANDROID_SDK_ROOT"] = str(sdk)
        android_dir = ROOT / "apps/android"
        local_wrapper = android_dir / ("gradlew.bat" if os.name == "nt" else "gradlew")
        if local_wrapper.is_file():
            gradle_cmd = str(local_wrapper)
        else:
            gradle_cmd = shutil.which("gradle.bat" if os.name == "nt" else "gradle")
            if not gradle_cmd:
                wrapper_root = Path.home() / ".gradle/wrapper/dists/gradle-8.13-bin"
                matches = sorted(wrapper_root.rglob("gradle.bat" if os.name == "nt" else "gradle")) if wrapper_root.is_dir() else []
                gradle_cmd = str(matches[0]) if matches else None
        if not gradle_cmd:
            parser.error("Gradle 8.13 is required for Android builds")
        if args.action == "android-release":
            required_vars = ("ANDROID_KEYSTORE_PATH", "ANDROID_KEYSTORE_PASS", "ANDROID_KEY_ALIAS", "ANDROID_KEY_PASS")
            missing = [k for k in required_vars if not env.get(k, "").strip()]
            if missing:
                parser.error(f"android-release requires signing env vars: {', '.join(missing)}")
            if not Path(env["ANDROID_KEYSTORE_PATH"].strip()).is_file():
                parser.error(f"Keystore file not found: {env['ANDROID_KEYSTORE_PATH']}")
            build_tools_root = Path(env.get("ANDROID_HOME", "")) / "build-tools"
            apksigner_name = "apksigner.bat" if os.name == "nt" else "apksigner"
            signers = sorted(build_tools_root.rglob(apksigner_name), reverse=True) if build_tools_root.is_dir() else []
            if not signers:
                parser.error("Android SDK build-tools apksigner is required for android-release verification")
            release_dir = android_dir / "app/build/outputs/apk/release"
            commands = [
                (android_dir, [gradle_cmd, "--no-daemon", "testDebugUnitTest", "lintRelease", "assembleRelease"]),
                (release_dir, [str(signers[0]), "verify", "--print-certs", "app-release.apk"]),
            ]
        else:
            tasks = ["testDebugUnitTest", "lintDebug"] if args.action == "android-test" else ["assembleDebug", "assembleRelease"]
            commands = [(android_dir, [gradle_cmd, "--no-daemon", *tasks])]
    elif args.action == "export-docs":
        commands = [(ROOT, [sys.executable, str(ROOT / "scripts/export_docs.py"), *args.targets])]
    elif args.action == "deps":
        if args.targets == ["xmax-upgrade"]:
            commands = [(ROOT / "apps/device", [npm, "install", "--save-exact", "@xmaxai/web-sdk@1.1.4"])]
        elif args.targets == ["xmax-remove-legacy"]:
            commands = [(ROOT / "apps/device", [npm, "uninstall", "@xmaxai/sdk"])]
        elif args.targets == ["device-icons"]:
            commands = [(ROOT / "apps/device", [npm, "install", "--save-exact", "lucide@0.468.0"])]
        elif args.targets == ["rtc-preload"]:
            commands = [(ROOT / "apps/device", [npm, "install", "--save-exact",
                         "agora-rtc-sdk-ng@4.24.8", "trtc-sdk-v5@5.20.2"])]
        else:
            commands = [
                (ROOT / "apps/server", [npm, "install", "--save-dev", "typescript@5.9.3", "@types/node@22", "@types/qrcode@1.5.6"]),
                (ROOT / "apps/admin", [npm, "install", "--save-dev", "typescript@5.9.3", "vue-tsc@3.1.4"]),
            ]
    elif args.action == "typecheck":
        py_files = [
            "scripts/manage.py",
            "scripts/process_control.py",
            "scripts/clean_test_artifacts.py",
            "scripts/deploy_admin.py",
            "scripts/prepare_head_runtime.py",
            "scripts/deploy_subscription.py",
            "scripts/deploy_consumer.py",
            "scripts/consumer_check.py",
            "scripts/inspect_device_performance.py",
            "scripts/verify_device_release.py",
            "scripts/free_voice_sidecar.py",
        ]
        device_cmd = (ROOT, [node, str(ROOT / "apps/admin/node_modules/typescript/bin/tsc"),
                             "--project", "apps/device/tsconfig.json"])
        py_cmd = (ROOT, [sys.executable, "-m", "py_compile", *py_files])
        if args.targets == ["device"]:
            commands = [device_cmd, py_cmd]
        elif not args.targets:
            commands = [
                *[(ROOT / f"apps/{name}", [node, str(ROOT / f"apps/{name}/node_modules/{tool}/bin/{binary}")])
                  for name, tool, binary in [("server", "typescript", "tsc"), ("admin", "vue-tsc", "vue-tsc.js")]],
                device_cmd,
                py_cmd,
            ]
        else:
            parser.error(f"Unknown typecheck target: {' '.join(args.targets)}")
    elif args.action == "experience-ui-check":
        files = ["scripts/ui-experience.mjs"] if args.targets == ["catalog"] else ["scripts/ui-experience.mjs", "scripts/ui-experience-consumer.mjs"]
        commands = [(ROOT, [node, name]) for name in files]
    elif args.action == "video-ui-check":
        commands = [(ROOT, [node, name]) for name in (["scripts/ui-device-sync.mjs"] if args.targets == ["sync"] else ["scripts/ui-character-recording.mjs"] if args.targets == ["recording"] else ["scripts/ui-device-performance.mjs"]
                    if args.targets == ["monitor"] else ["scripts/ui-video-feedback.mjs", "scripts/ui-device-performance.mjs"])]
    elif args.action == "consumer-ui-check":
        commands = [(ROOT, [node, "scripts/ui-consumer.mjs"])]
    elif args.action == "ui-check":
        commands = [(ROOT, [node, "scripts/ui-check.mjs"])]
    elif args.action == "role-ui-check":
        commands = [(ROOT, [node, "scripts/ui-role-upload.mjs"])]
    elif args.action == "merchant-ui-check":
        commands = [(ROOT, [node, "scripts/ui-merchant-redesign.mjs"])]
    elif args.action == "reference-ui-check":
        script = "ui-garment-import.mjs" if args.targets == ["import"] else "ui-tryon-reference-admin.mjs" if args.targets == ["tryon"] else "ui-reference.mjs"
        commands = [(ROOT, [node, f"scripts/{script}"])]
    elif args.action == "online-ui-check":
        commands = [(ROOT, [node, "scripts/ui-online-admin.mjs"])]
    elif args.action == "device-ui-check":
        script = "ui-character-ads.mjs" if args.targets == ["character-ads"] else "ui-ad-links.mjs" if args.targets == ["ad-links"] else "ui-player.mjs" if args.targets == ["player"] else "ui-device-demo.mjs"
        commands = [(ROOT, [node, f"scripts/{script}"])]
    elif args.action == "home-entry-check":
        files = ["scripts/ui-device-wifi.mjs"] if args.targets == ["wifi"] else ["scripts/ui-device-camera.mjs"] if args.targets == ["camera"] else ["scripts/ui-mirror-entry.mjs"] if args.targets == ["mirror"] else ["scripts/ui-camera-framing.mjs"] if args.targets == ["framing"] else ["scripts/profile-tryon-startup.mjs"] if args.targets == ["profile"] else ["scripts/ui-device-controls.mjs"] if args.targets == ["controls"] else ["scripts/ui-xmax-direct.mjs"] if args.targets in (["head"], ["lifecycle"]) else [
            "scripts/ui-home-entry.mjs", "scripts/ui-xmax-direct.mjs"]
        if args.targets == ["selection"]:
            files = ["scripts/ui-flash-list.mjs"]
        elif args.targets == ["sequence"]:
            files = ["scripts/ui-flash-sequence.mjs"]
        elif args.targets == ["playback"]:
            files = ["scripts/ui-playback-diagnostics.mjs"]
        elif args.targets == ["preparation"]:
            files = ["scripts/ui-tryon-preparation.mjs"]
        elif args.targets == ["home-camera"]:
            files = ["scripts/ui-home-camera-warmup.mjs"]
        elif args.targets == ["character-camera"]:
            files = ["scripts/ui-character-warmup.mjs"]
        elif args.targets == ["recording-source"]:
            files = ["scripts/ui-recording-source.mjs"]
        elif args.targets == ["camera-constraints"]:
            files = ["scripts/probe-camera-constraints.mjs"]
        elif args.targets == ["workspace"]:
            files = ["scripts/ui-tryon-workspace.mjs"]
        elif args.targets == ["navigation"]:
            files = ["scripts/ui-home-entry.mjs"]
        commands = [(ROOT, [node, file]) for file in files]
    elif args.action == "outfit-ui-check":
        commands = [(ROOT, [node, "scripts/ui-outfit-display.mjs"])]
    elif args.action in ("tryon-display-check", "tryon-reference-check"):
        commands = [(ROOT, [node, "scripts/ui-tryon-inputs.mjs" if args.targets == ["inputs"] else "scripts/ui-tryon-workspace.mjs"])]
    elif args.action == "subscription-ui-check":
        commands = [(ROOT, [node, "scripts/ui-subscription.mjs"])]
    elif args.action == "exposure-ui-check":
        commands = [(ROOT, [node, "scripts/ui-exposure.mjs"])]
    elif args.action == "scope-ui-check":
        commands = [(ROOT, [node, "scripts/ui-device-scope.mjs"])]
    elif args.action == "demo-live-ui-check":
        commands = [(ROOT, [node, "scripts/ui-demo-live.mjs"])]
    elif args.action == "kiosk-ipc-check":
        commands = [(ROOT, [node, "scripts/check-kiosk-ipc.mjs"])]
    elif args.action == "download-ui-check":
        commands = [(ROOT, [node, "scripts/ui-kiosk-download.mjs"])]
    elif args.action == "billing-audit":
        commands = [(ROOT, [node, "scripts/audit_billing.mjs"])]
    elif args.action == "lifecycle-audit":
        commands = [(ROOT, [node, "scripts/ui-xmax-direct.mjs"])]
    elif args.action == "security-frontend-check":
        commands = [(ROOT, [node, "--test", "scripts/security-frontend.test.mjs", "scripts/anti-ai-frontend.test.mjs"])]
    elif args.action == "voice-agent-check":
        commands = [(ROOT, [node, "--experimental-vm-modules", "--test", "scripts/voice-agent.test.mjs"])]
    elif args.action == "voice-ui-check":
        commands = [(ROOT, [node, "scripts/ui-voice-agent.mjs"])]
    elif args.action == "ai-guard-check":
        commands = [(ROOT, [node, "scripts/ai-guard-assets-check.mjs", "--app", "both"])]
    elif args.action == "security-ui-check":
        commands = [(ROOT, [node, "scripts/ui-security.mjs"])]
    elif args.action == "identity-check" and args.targets == ["sync"]:
        commands = [(ROOT, [node, "--test", "scripts/device-sync.test.mjs"])]
    elif args.action == "identity-check" and args.targets == ["diagnostics"]:
        commands = [(ROOT, [node, "--test", "scripts/tryon-diagnostics.test.mjs"])]
    elif args.action == "identity-check":
        commands = [(ROOT, [node, "--experimental-vm-modules", "--test",
                           "scripts/device-identity.test.mjs", "scripts/kiosk-identity.test.mjs",
                           "scripts/tryon-errors.test.mjs"])]
    elif args.action == "test":
        files = args.targets or sorted(p.name for p in (ROOT / "apps/server/test").glob("*.test.js"))
        if any(Path(name).name != name or not name.endswith(".test.js") for name in files):
            parser.error("Test targets must be filenames ending in .test.js")
        commands = [(ROOT / "apps/server", [node, "--test", *[f"test/{name}" for name in files]])]
    elif args.action == "build":
        apps = args.targets or ["admin"]
        if any(name not in ("admin", "device") for name in apps):
            parser.error("Build targets: admin, device")
        commands = []
        if "device" in apps:
            commands.append((ROOT, [sys.executable, "scripts/prepare_head_runtime.py"]))
        commands.extend((ROOT / f"apps/{name}", [npm, "run", "build"]) for name in apps)
    elif args.action == "server":
        if args.port:
            env["PORT"] = str(args.port)
        commands = [(ROOT / "apps/server", [node, "--env-file-if-exists=.env", "src/server.js"])]
    elif args.action == "preview":
        if args.port:
            env["PORT"] = str(args.port)
        env["DATA_DIR"] = str(LOGS / "preview-data")
        commands = [(ROOT, [node, "scripts/preview.mjs"])]
    elif args.action == "device":
        commands = [(ROOT / "apps/device", [npm, "run", "dev", "--", "--host", "127.0.0.1",
                                          "--port", str(args.port or 15190), "--strictPort"])]
    else:
        commands = [(ROOT / "apps/admin", [npm, "run", "dev", "--", "--host", "127.0.0.1",
                                         "--port", str(args.port or 15173), "--strictPort"])]
    log_path = LOGS / f"{args.action}-{datetime.now():%Y%m%d-%H%M%S-%f}.log"
    print(f"Log: {log_path}", flush=True)
    with log_path.open("w", encoding="utf-8") as log:
        for cwd, command in commands:
            log.write(f"CWD: {cwd}\nCOMMAND: {subprocess.list2cmdline(command)}\n")
            log.flush()
            process = subprocess.Popen(command, cwd=cwd, env=env, stdout=subprocess.PIPE,
                                       stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace")
            try:
                for line in process.stdout:
                    sys.stdout.write(line)
                    log.write(line)
                    log.flush()
                code = process.wait()
            except KeyboardInterrupt:
                if os.name == "nt":
                    subprocess.run(
                        ["taskkill.exe", "/PID", str(process.pid), "/T", "/F"],
                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15, check=False,
                    )
                else:
                    process.terminate()
                try:
                    process.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=5)
                log.write("EXIT: 130\n")
                return 130
            log.write(f"EXIT: {code}\n")
            log.flush()
            if code:
                return code
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
