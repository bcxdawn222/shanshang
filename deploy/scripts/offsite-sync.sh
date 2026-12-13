#!/usr/bin/env bash
# 以服务用户 shanshang 运行，在其 crontab 中设置 OFFSITE_TARGET 后加入：
#   0 4 * * * bash /opt/shanshang/current/scripts/offsite-sync.sh >> /var/backups/shanshang/offsite-sync.log 2>&1
# 04:00 在 03:30 数据库备份之后。也可手动在该服务用户的环境中运行此脚本。
# BACKUP_DIR 与 MEDIA_DIR 可覆盖默认源目录。目标使用绝对目录或 user@host:/path。
set -euo pipefail

PATH="/usr/local/bin:$PATH"
: "${OFFSITE_TARGET:?请设置 OFFSITE_TARGET（绝对目录或 user@host:/path）}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/shanshang}"
MEDIA_DIR="${MEDIA_DIR:-/var/lib/shanshang/media}"

umask 077
cd /
[[ -d "$BACKUP_DIR" && -d "$MEDIA_DIR" ]] || { echo '数据库备份目录或媒体目录不存在' >&2; exit 1; }
exec 9>"$BACKUP_DIR/.offsite-sync.lock"
flock -n 9 || { echo '已有异地同步在运行' >&2; exit 1; }

target_root="${OFFSITE_TARGET%/}"
if [[ "$OFFSITE_TARGET" == /* ]]; then
  mkdir -p -- "$target_root/db" "$target_root/media"
elif [[ "$OFFSITE_TARGET" =~ ^([a-zA-Z0-9_][a-zA-Z0-9_.-]*@[a-zA-Z0-9_][a-zA-Z0-9_.-]*):(/.*)$ ]]; then
  remote_host="${BASH_REMATCH[1]}"
  remote_path="${BASH_REMATCH[2]%/}"
  remote_path="${remote_path//\'/\'\\\'\'}"
  ssh -o BatchMode=yes -- "$remote_host" "mkdir -p -- '$remote_path/db' '$remote_path/media'"
else
  echo 'OFFSITE_TARGET 只支持绝对目录或 user@host:/path' >&2
  exit 1
fi

rsync -a --protect-args --include='/shanshang-*.db.gz' --exclude='*' -- "$BACKUP_DIR/" "$target_root/db/"
rsync -a --protect-args -- "$MEDIA_DIR/" "$target_root/media/"
echo "$(date '+%F %T') 异地同步完成"
