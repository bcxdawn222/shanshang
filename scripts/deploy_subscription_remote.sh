#!/usr/bin/env bash
set -euo pipefail
previous='@PREVIOUS@'
version='@VERSION@'
release="/opt/shanshang/releases/$version"
backend="$release-backend"
backup="/opt/shanshang/backups/$version"
archive='@ARCHIVE@'
test "$(readlink -f /opt/shanshang/current)" = "$previous"
test ! -e "$release"
test ! -e "$backend"
test ! -e "$backup"
test "$(sha256sum "$archive" | cut -d' ' -f1)" = '@DIGEST@'
test -s /var/lib/shanshang/shanshang.db
if test '@FEATURE@' = character-recording || test '@FEATURE@' = character-diagnostics || test '@FEATURE@' = character-ads || test '@FEATURE@' = device-switch || test '@FEATURE@' = anti-reverse || test '@FEATURE@' = sizing-pin; then
  command -v ffmpeg
  command -v ffprobe
  ffmpeg -hide_banner -encoders 2>/dev/null | grep 'libx264 '
fi
install -d -m 700 "$backup"
cp -a /etc/shanshang/server.env "$backup/server.env"
cp -a /etc/nginx/shanshang-locations.conf "$backup/nginx-locations.conf"
printf '%s\n' "$previous" > "$backup/previous-release.txt"
cp -a "$previous" "$backend"
if test ! -L "$backend/server"; then
  install -d "$backend/apps"
  mv "$backend/server" "$backend/apps/server"
  ln -s apps/server "$backend/server"
fi
tar -xzf "$archive" -C "$backend" apps/server packages scripts
cmp "$previous/server/package.json" "$backend/server/package.json"
if test '@FEATURE@' = garment-review; then
  cmp "$previous/packages/shared/package.json" "$backend/packages/shared/package.json"
  diff -qr "$previous/packages/shared/src" "$backend/packages/shared/src"
fi
node "$backend/scripts/subscription-release-check.mjs" backup /var/lib/shanshang/shanshang.db "$backup/before.db" "$backend/server"
node "$backend/scripts/subscription-release-check.mjs" verify "$backup/before.db" "$backup/rehearsal.db" "$backend/server" "$previous/server"
if test '@FEATURE@' = character-recording || test '@FEATURE@' = character-diagnostics || test '@FEATURE@' = character-ads || test '@FEATURE@' = device-switch || test '@FEATURE@' = anti-reverse || test '@FEATURE@' = sizing-pin; then
  node "$backend/scripts/character-recording-check.mjs" "$backend/server"
fi
if test -n '@TEST_DEVICE_ID@'; then
  test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM device d JOIN account a ON a.id=d.merchant_id WHERE d.id=@TEST_DEVICE_ID@ AND d.status='bound' AND a.username='@TEST_MERCHANT@' AND a.role='merchant'")" -eq 1
fi
if test '@REHEARSE_ONLY@' = 1; then
  echo "预演完成，未切换应用或修改生产配置。备份目录：$backup"
  exit 0
fi
printf '%s\n' "$version-backend" > "$backend/VERSION"
cp -a "$backend" "$release"
test "$(readlink -f "$release")" = "/opt/shanshang/releases/$version"
test ! -L "$release/admin"
test ! -L "$release/device"
if test '@FEATURE@' = garment-review; then
  rm -rf -- "$release/admin"
  tar -xzf "$archive" -C "$release" admin
  diff -qr "$previous/device" "$release/device"
else
  rm -rf -- "$release/admin" "$release/device"
  tar -xzf "$archive" -C "$release" admin device
fi
if test '@FEATURE@' = consumer || test '@FEATURE@' = experience; then
  tar -xzf "$archive" -C "$release" consumer-pickup-nginx.conf
fi
printf '%s\n' "$version" > "$release/VERSION"
test -s "$release/admin/index.html"
test -s "$release/device/index.html"
activated=0
switch_to() {
  ln -s "$1" /opt/shanshang/current.subscription-next
  mv -Tf /opt/shanshang/current.subscription-next /opt/shanshang/current
}
rollback() {
  status=$?
  trap - EXIT
  if test "$status" -ne 0; then
    cp -p "$backup/server.env" /etc/shanshang/server.env
    if test "$activated" -eq 1; then
      fallback="$previous"
      if { test '@FEATURE@' = consumer || test '@FEATURE@' = experience; } && test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM sqlite_master WHERE name='consumer_order'")" -gt 0; then
        if test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM consumer_order WHERE payment_status='paid'")" -gt 0; then fallback="$backend"; fi
      fi
      switch_to "$fallback"
      systemctl restart shanshang
    fi
    cp "$backup/nginx-locations.conf" /etc/nginx/shanshang-locations.conf
    nginx -t && systemctl reload nginx
    echo '已回退应用版本，保留兼容新增表/列；未恢复旧库覆盖交易。' >&2
  fi
  exit "$status"
}
trap rollback EXIT
if test '@FEATURE@' = consumer || test '@FEATURE@' = experience; then
  python3 - "$release/consumer-pickup-nginx.conf" <<'PY'
from pathlib import Path
import re
import sys
env = Path('/etc/shanshang/server.env')
text = env.read_text(encoding='utf-8')
for key in ('CONSUMER_ONLINE_ENABLED', 'CONSUMER_CHARACTER_ENABLED'):
    entries = re.findall(r'^' + key + r'=(.*)$', text, flags=re.M)
    if any(value.strip() != '0' for value in entries):
        raise RuntimeError('本批只发布关闭收费版本，已有开关值必须先核验')
    if not entries:
        text = text.rstrip() + '\n' + key + '=0\n'
test_id = '@TEST_DEVICE_ID@'
if test_id:
    key = 'CONSUMER_TEST_DEVICE_IDS'
    entries = re.findall(r'^' + key + r'=(.*)$', text, flags=re.M)
    if any(value.strip() not in ('', test_id) for value in entries):
        raise RuntimeError('现有免费名单与本批指定设备不同，拒绝覆盖')
    text = re.sub(r'^' + key + r'=.*\n?', '', text, flags=re.M)
    text = text.rstrip() + '\n' + key + '=' + test_id + '\n'
env.write_text(text, encoding='utf-8')
config = Path('/etc/nginx/shanshang-locations.conf')
current = config.read_text(encoding='utf-8')
begin, end = '# BEGIN SHANSHANG CONSUMER PICKUP', '# END SHANSHANG CONSUMER PICKUP'
fragment = Path(sys.argv[1]).read_text(encoding='utf-8').strip()
if begin in current:
    if end not in current[current.index(begin):]:
        raise RuntimeError('领取页nginx片段缺少END')
    current = re.sub(re.escape(begin) + r'.*?' + re.escape(end), lambda match: fragment, current, flags=re.S)
else:
    current = current.rstrip() + '\n' + fragment + '\n'
config.write_text(current, encoding='utf-8')
PY
  nginx -t
  systemctl reload nginx
fi
test "$(readlink -f /opt/shanshang/current)" = "$previous"
activated=1
switch_to "$backend"
systemctl restart shanshang
healthy=0
for attempt in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8300/api/health >/dev/null; then healthy=1; break; fi
  sleep 1
done
test "$healthy" -eq 1
test "$(sqlite3 /var/lib/shanshang/shanshang.db 'PRAGMA integrity_check')" = 'ok'
test -z "$(sqlite3 /var/lib/shanshang/shanshang.db 'PRAGMA foreign_key_check')"
test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM schema_migration WHERE name='@MIGRATION@'")" -eq 1
if test '@FEATURE@' = character-recording || test '@FEATURE@' = character-diagnostics || test '@FEATURE@' = character-ads || test '@FEATURE@' = device-switch || test '@FEATURE@' = anti-reverse; then
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/device/character-sessions/1/recording)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/consumer/recordings/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa)" = '404'
fi
if test '@FEATURE@' = character-ads; then
  test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM schema_migration WHERE name IN ('022_character_duration.sql','023_ad_video_links.sql','024_character_floating_ads.sql')")" -eq 3
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/admin/character-ads)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/admin/ads/links)" = '401'
fi
if test '@FEATURE@' = device-switch || test '@FEATURE@' = anti-reverse; then
  test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM schema_migration WHERE name IN ('024_character_floating_ads.sql','025_hot_indexes.sql')")" -eq 2
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/device/heartbeat)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/admin/points/plans)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/admin/character-ads)" = '401'
fi
if test '@FEATURE@' = anti-reverse; then
  headers="$(curl -fsSI http://127.0.0.1:8300/api/health)"
  printf '%s' "$headers" | grep -qi '^x-content-type-options: *nosniff'
  printf '%s' "$headers" | grep -qi '^x-frame-options: *DENY'
  printf '%s' "$headers" | grep -qi '^x-download-options: *noopen'
  printf '%s' "$headers" | grep -qi '^cache-control: *no-store'
  health_body="$(curl -fsS http://127.0.0.1:8300/api/health)"
  printf '%s' "$health_body" | grep -q '"engineConfigured":true'
  ! printf '%s' "$health_body" | grep -qi 'xmax'
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/device/xmax-key)" = '404'
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/device/rt-token)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"model":"x2.1"}' http://127.0.0.1:8300/api/device/rt/session)" = '401'
fi
if test '@FEATURE@' = sizing-pin; then
  headers="$(curl -fsSD - -o /dev/null http://127.0.0.1:8300/api/health)"
  printf '%s' "$headers" | grep -qi '^x-content-type-options: *nosniff'
  printf '%s' "$headers" | grep -qi '^x-frame-options: *DENY'
  printf '%s' "$headers" | grep -qi '^x-download-options: *noopen'
  printf '%s' "$headers" | grep -qi '^cache-control: *no-store'
  health_body="$(curl -fsS http://127.0.0.1:8300/api/health)"
  printf '%s' "$health_body" | grep -q '"ok":true'
  ! printf '%s' "$health_body" | grep -qi 'xmax'
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/device/rt-token)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"model":"x2.1"}' http://127.0.0.1:8300/api/device/rt/session)" = '401'
  test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM schema_migration WHERE name IN ('027_agent_usage.sql','028_architecture_hardening.sql','029_body_posture_sizing.sql','030_i18n_imperial_sizing.sql','031_contact_site_extras.sql')")" -eq 5
  test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT COUNT(*) FROM device WHERE sizing_enabled != 0")" -eq 0
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{"pin":"000000"}' http://127.0.0.1:8300/api/device/maintenance/verify)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/admin/size-charts)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/merchant/size-charts)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/admin/site-extras)" = '401'
  test -s "$release/device/head-runtime/pose_landmarker_full.task"
  test -s "$release/device/head-runtime/pose_landmarker_full.task.gz"
  test -s "$release/device/head-runtime/vision_wasm_module_internal.wasm.gz"
fi
if test '@FEATURE@' = overseas-points; then
  for route in admin/settings/overseas admin/training-boost/config merchant/training-boost/config device/points/dashboard; do
    test "$(curl -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1:8300/api/$route")" = '401'
  done
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST 'http://127.0.0.1:8300/api/merchant/training-boost/orders/TB000000000000000000000000000000/mock-pay')" = '404'
  test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT value FROM setting WHERE key='fast_train_provider'")" = 'unconfigured'
  test "$(sqlite3 /var/lib/shanshang/shanshang.db "SELECT length(value) FROM setting WHERE key='fast_train_price_minor'")" = '0'
fi
test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/merchant/subscriptions)" = '401'
test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/merchant/stats)" = '401'
test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/dicts)" = '200'
if test '@FEATURE@' = garment-review; then
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:8300/api/merchant/garments/advance-review)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' 'http://127.0.0.1:8300/api/admin/garments?advanceRequested=true')" = '401'
fi
if test '@FEATURE@' = consumer || test '@FEATURE@' = experience; then
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/admin/consumer-orders)" = '401'
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/device/consumer-catalog)" = '401'
  test -s "$release/device/head-runtime/pose_landmarker_lite.task"
fi
if test '@FEATURE@' = experience; then
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/admin/consumer-test-access)" = '401'
  test -s "$release/device/head-runtime/selfie_multiclass.tflite"
fi
switch_to "$release"
systemctl restart shanshang
healthy=0
for attempt in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8300/api/health >/dev/null; then healthy=1; break; fi
  sleep 1
done
test "$healthy" -eq 1
curl -fsS http://127.0.0.1/sl/admin/ >/dev/null
curl -fsS http://127.0.0.1/mc/ >/dev/null
if test '@FEATURE@' = coupon-scans; then
  test "$(curl -sS -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1/sl/s/invalid/scan)" = '204'
  test "$(curl -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:8300/api/merchant/redemptions)" = '401'
fi
systemctl is-active shanshang
if test '@FEATURE@' = garment-review; then
  diff -qr "$previous/device" "$release/device"
  cmp "$backup/server.env" /etc/shanshang/server.env
  cmp "$backup/nginx-locations.conf" /etc/nginx/shanshang-locations.conf
fi
if test '@FEATURE@' = device-switch || test '@FEATURE@' = anti-reverse || test '@FEATURE@' = sizing-pin || test '@FEATURE@' = overseas-points; then
  cmp "$backup/server.env" /etc/shanshang/server.env
  cmp "$backup/nginx-locations.conf" /etc/nginx/shanshang-locations.conf
fi
readlink -f /opt/shanshang/current
echo "备份目录：$backup"
