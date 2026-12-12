#!/usr/bin/env bash
# 闪裳Live · 发布到服务器 / 回滚
#
# 用法（本地执行，先 bash deploy/scripts/build.sh）：
#   DEPLOY_HOST=<USER>@<SERVER> bash deploy/scripts/deploy.sh                 # 发布 deploy/out 下最新的包
#   DEPLOY_HOST=<USER>@<SERVER> bash deploy/scripts/deploy.sh deploy/out/shanshang-<版本>.tar.gz
#   DEPLOY_HOST=<USER>@<SERVER> bash deploy/scripts/deploy.sh --rollback      # 切回上一个版本
#   DEPLOY_HOST=<USER>@<SERVER> bash deploy/scripts/deploy.sh --rollback <版本>
#
# 环境变量：
#   DEPLOY_HOST   必填，ssh 目标（用户需能 sudo；用 root 登录时设 SUDO=）
#   DEPLOY_PORT   ssh 端口，默认 22
#   APP_ROOT      服务器安装目录，默认 /opt/shanshang（releases/<版本> + current 软链）
#   SERVICE       systemd 服务名，默认 shanshang
#   KEEP_RELEASES 保留的版本数，默认 5
#   SUDO          默认 sudo
#   FORCE_ROLLBACK=1  确认风险后允许手动切回缺少已执行迁移的版本
#
# 服务器端流程：上传 → 解压到 releases/<版本> → npm ci --omit=dev → 备份数据库 →
#   切换 current 软链 → 重启服务 → 健康检查（失败自动切回上一版本）。
# 回滚只切代码，不动数据库；需要恢复数据库见部署手册。
set -euo pipefail

: "${DEPLOY_HOST:?请设置 DEPLOY_HOST，例如 DEPLOY_HOST=<USER>@<SERVER>}"
DEPLOY_PORT="${DEPLOY_PORT:-22}"
APP_ROOT="${APP_ROOT:-/opt/shanshang}"
SERVICE="${SERVICE:-shanshang}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
SUDO="${SUDO-sudo}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SSH=(ssh -p "$DEPLOY_PORT" -o BatchMode=yes "$DEPLOY_HOST")

MODE="deploy"
TARGET=""
if [[ "${1:-}" == "--rollback" ]]; then
  MODE="rollback"
  TARGET="${2:-}"
else
  TARGET="${1:-}"
fi

for v in APP_ROOT SERVICE; do
  if [[ ! "${!v}" =~ ^[A-Za-z0-9._/-]+$ ]]; then
    echo "$v 含非法字符：${!v}" >&2
    exit 1
  fi
done
if [[ ! "$KEEP_RELEASES" =~ ^[1-9][0-9]*$ ]]; then
  echo "KEEP_RELEASES 须为正整数：$KEEP_RELEASES" >&2
  exit 1
fi

# 服务器上执行的公共函数：切换 current 并做健康检查
REMOTE_LIB='
set -euo pipefail
switch_to() {
  ln -sfn "$APP_ROOT/releases/$1" "$APP_ROOT/current.new"
  mv -Tf "$APP_ROOT/current.new" "$APP_ROOT/current"
  systemctl restart "$SERVICE"
}
health() {
  local port
  port="$(sed -n "s/^PORT=//p" /etc/shanshang/server.env 2>/dev/null | tr -d "\r" | tail -n1 || true)"
  for _ in $(seq 1 15); do
    if curl -fsS --connect-timeout 2 --max-time 5 "http://127.0.0.1:${port:-8300}/api/health" >/dev/null 2>&1; then return 0; fi
    sleep 2
  done
  return 1
}

last_backup() {
  local marker="$1/pre-deploy-backup"
  if [[ -s "$marker" ]]; then
    local backup
    IFS= read -r backup < "$marker"
    if [[ -f "$backup" ]]; then
      echo "发布前备份：$backup" >&2
    else
      echo "发布前备份已不在本机：$backup" >&2
    fi
  else
    local candidate
    candidate="$(find /var/backups/shanshang -maxdepth 1 -type f -name "shanshang-*.db.gz" -print 2>/dev/null | sort | tail -n 1 || true)"
    echo "没有发布前备份记录。最近的数据库备份：${candidate:-未找到}" >&2
  fi
}
'

# 旧版本也可作为目标。通过 stdin 加载检查器，由目标发布目录解析 better-sqlite3。
MIGRATION_TOOL="$(cat "$ROOT/apps/server/src/tools/migrationDiff.js")"
read -r -d "" REMOTE_MIGRATIONS <<EOF || true
migration_check() {
  local release="\$1"
  [[ -f /var/lib/shanshang/shanshang.db ]] || return 0
  (cd "\$release/server" && runuser -u shanshang -- node --input-type=module - /var/lib/shanshang/shanshang.db src/migrations <<'MIGRATION_CHECK_JS'
$MIGRATION_TOOL
MIGRATION_CHECK_JS
  )
}
EOF

if [[ "$MODE" == "rollback" ]]; then
  if [[ -n "$TARGET" && ! "$TARGET" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "版本号含非法字符：$TARGET" >&2
    exit 1
  fi
  force=0
  [[ "${FORCE_ROLLBACK:-0}" != 1 ]] || force=1
  echo "==> 回滚 $DEPLOY_HOST ${TARGET:-（上一版本）}"
  "${SSH[@]}" "$SUDO env APP_ROOT='$APP_ROOT' SERVICE='$SERVICE' TARGET='$TARGET' FORCE_ROLLBACK='$force' bash -s" <<EOF
$REMOTE_LIB
$REMOTE_MIGRATIONS
cur="\$(basename "\$(readlink -f "\$APP_ROOT/current")")"
if [[ -z "\$TARGET" ]]; then
  TARGET="\$(ls -1 "\$APP_ROOT/releases" | sort -V | awk -v c="\$cur" '\$0==c {exit} {prev=\$0} END {print prev}')"
fi
[[ -n "\$TARGET" && -d "\$APP_ROOT/releases/\$TARGET" ]] || { echo "找不到可回滚的版本：\$TARGET" >&2; exit 1; }
migration_status=0
migration_check "\$APP_ROOT/releases/\$TARGET" || migration_status=\$?
if (( migration_status != 0 )); then
  last_backup "\$APP_ROOT/releases/\$cur"
  if (( migration_status != 2 )); then
    echo "迁移检查未完成，停止回滚" >&2
    exit 1
  fi
  if [[ "\$FORCE_ROLLBACK" != 1 ]]; then
    echo "以上迁移已在数据库中应用，目标版本缺少对应文件。确认风险后可设置 FORCE_ROLLBACK=1" >&2
    exit 1
  fi
  echo "FORCE_ROLLBACK=1：带迁移差异继续回滚" >&2
fi
echo "当前 \$cur → 切到 \$TARGET"
switch_to "\$TARGET"
health || { echo "回滚后健康检查失败，请 journalctl -u \$SERVICE 排查" >&2; exit 1; }
echo "回滚完成：\$TARGET"
EOF
  exit 0
fi

PKG="${TARGET:-$(ls -1t "$ROOT"/deploy/out/shanshang-*.tar.gz 2>/dev/null | head -n1 || true)}"
if [[ -z "$PKG" || ! -f "$PKG" ]]; then
  echo "找不到发布包；先执行 bash deploy/scripts/build.sh" >&2
  exit 1
fi
NAME="$(basename "$PKG" .tar.gz)"
if [[ "$NAME" != shanshang-* ]]; then
  echo "包名不符合 shanshang-<版本>.tar.gz：$PKG" >&2
  exit 1
fi
VERSION="${NAME#shanshang-}"
if [[ ! "$VERSION" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "包名不符合 shanshang-<版本>.tar.gz：$PKG" >&2
  exit 1
fi

REMOTE_TMP="/tmp/$NAME.tar.gz"
echo "==> 上传 $NAME 到 $DEPLOY_HOST"
scp -P "$DEPLOY_PORT" -o BatchMode=yes "$PKG" "$DEPLOY_HOST:$REMOTE_TMP"

echo "==> 服务器安装并切换"
"${SSH[@]}" "$SUDO env APP_ROOT='$APP_ROOT' SERVICE='$SERVICE' KEEP='$KEEP_RELEASES' VERSION='$VERSION' PKG='$REMOTE_TMP' bash -s" <<EOF
$REMOTE_LIB
$REMOTE_MIGRATIONS
tmp=""
trap 'rm -rf "\$tmp" "\$PKG"' EXIT
REL="\$APP_ROOT/releases/\$VERSION"
[[ ! -e "\$REL" ]] || { echo "版本已存在：\$REL（换个 VERSION 重新构建）" >&2; exit 1; }
install -d -m 755 "\$APP_ROOT/releases"
tmp="\$(mktemp -d "\$APP_ROOT/releases/.unpack.XXXXXX")"
chmod 755 "\$tmp"
tar -xzf "\$PKG" -C "\$tmp"
stage="\$tmp/shanshang-\$VERSION"
[[ -d "\$stage" ]] || { echo "发布包缺少目录 shanshang-\$VERSION" >&2; exit 1; }

# 兼容 Windows Git Bash 打包（ln -s 可能降级为目录复制），在 Linux 目标机强制恢复软链层级
if [[ -d "\$stage/apps/server" && ! -L "\$stage/server" ]]; then
  rm -rf "\$stage/server"
  ln -sfn apps/server "\$stage/server"
fi

# 先在临时目录完成依赖安装、权限设置与发布前备份，再原子移入 releases/，防止失败残余污染回滚列表
# better-sqlite3 的预编译包默认从 GitHub 下载，服务器连 GitHub 常超时，超时后退回现场编译又因系统 Python 3.6 太老失败；
# 改从 npmmirror 下载同一个预编译包（可用环境变量覆盖）
(cd "\$stage/server" && npm_config_better_sqlite3_binary_host="\${npm_config_better_sqlite3_binary_host:-https://registry.npmmirror.com/-/binary/better-sqlite3}" \
  npm ci --omit=dev --no-audit --no-fund)
chown -R root:root "\$stage"
chmod -R u=rwX,go=rX "\$stage"

# 发布前备份数据库（首次部署还没有库则跳过）
if [[ -f /var/lib/shanshang/shanshang.db ]]; then
  backup_log="\$(runuser -u shanshang -- env APP_DIR="\$stage/server" bash "\$stage/scripts/backup-db.sh")"
  printf '%s\n' "\$backup_log"
  printf '%s\n' "\$backup_log" | sed -n 's/^.* 备份完成：//p' > "\$stage/pre-deploy-backup"
fi

mv "\$stage" "\$REL"

prev=""
[[ -L "\$APP_ROOT/current" && -d "\$APP_ROOT/current" ]] && prev="\$(basename "\$(readlink -f "\$APP_ROOT/current")")"
if ! switch_to "\$VERSION" || ! health; then
  echo "发布切换或健康检查失败" >&2
  if [[ -n "\$prev" ]]; then
    if ! migration_check "\$APP_ROOT/releases/\$prev"; then
      echo "自动回滚警告：存在迁移差异或检查失败" >&2
      last_backup "\$REL"
    fi
    echo "自动切回 \$prev" >&2
    switch_to "\$prev" && health || echo "回滚后健康检查异常，请立即排查 journalctl -u \$SERVICE" >&2
  else
    rm -f "\$APP_ROOT/current"
  fi
  rm -rf "\$REL"
  exit 1
fi
echo "发布完成：\$VERSION（上一版本：\${prev:-无}）"

# 只保留最近 KEEP 个版本，当前版本永不删除
cur="\$(basename "\$(readlink -f "\$APP_ROOT/current")")"
ls -1 "\$APP_ROOT/releases" | sort -V | head -n -"\$KEEP" | while read -r old; do
  [[ "\$old" == "\$cur" ]] || rm -rf "\$APP_ROOT/releases/\$old"
done
EOF
