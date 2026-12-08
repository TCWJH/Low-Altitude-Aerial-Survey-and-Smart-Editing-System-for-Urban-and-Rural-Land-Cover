#!/usr/bin/env bash
# 一键恢复(RTO <= 30 分钟)(负责人 D)
# 用法: ./restore_db.sh backups/lailcs_20260101_020000.dump.gz
set -euo pipefail
cd "$(dirname "$0")/.."
source .env

BACKUP_FILE="$1"
[ -f "$BACKUP_FILE" ] || { echo "备份文件不存在: $BACKUP_FILE"; exit 1; }

# 1. 校验 SHA256(存在校验文件时)
if [ -f "${BACKUP_FILE}.sha256" ]; then
    sha256sum -c "${BACKUP_FILE}.sha256"
fi

# 2. 解压并恢复(--clean 先删旧对象,--if-exists 容错)
gunzip -k "$BACKUP_FILE"
docker compose cp "${BACKUP_FILE%.gz}" db:/tmp/restore.dump
docker compose exec -T db pg_restore -U "${POSTGRES_USER:-lailcs}" -d "${POSTGRES_DB:-lailcs}" \
    --clean --if-exists /tmp/restore.dump
docker compose exec -T db rm /tmp/restore.dump
rm "${BACKUP_FILE%.gz}"

echo "恢复完成,请执行数据比对: SELECT count(*) FROM polygons; SELECT max(version) FROM versions;"
