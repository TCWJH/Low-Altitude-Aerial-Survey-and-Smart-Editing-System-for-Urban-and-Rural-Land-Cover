#!/usr/bin/env bash
# LAI-LCS 数据库每日全量备份(RPO <= 24h)(负责人 D)
# crontab: 0 2 * * * /opt/lailcs/scripts/backup_db.sh >> /opt/lailcs/logs/backup.log 2>&1
set -euo pipefail

cd "$(dirname "$0")/.."                       # 项目根目录
source .env                                   # POSTGRES_USER / POSTGRES_DB

TS=$(date +%Y%m%d_%H%M%S)
BACKUP_DIR="./backups"
ARCHIVE_DIR="./backups/weekly"
mkdir -p "$BACKUP_DIR" "$ARCHIVE_DIR" ./logs

# 1. pg_dump 自定义格式(支持并行恢复)
docker compose exec -T db pg_dump -U "${POSTGRES_USER:-lailcs}" -d "${POSTGRES_DB:-lailcs}" -Fc \
    -f /tmp/lailcs_${TS}.dump
docker compose cp db:/tmp/lailcs_${TS}.dump "$BACKUP_DIR/lailcs_${TS}.dump"
docker compose exec -T db rm /tmp/lailcs_${TS}.dump

# 2. 完整性校验:gzip 压缩 + SHA256 校验和
gzip -9 "$BACKUP_DIR/lailcs_${TS}.dump"
sha256sum "$BACKUP_DIR/lailcs_${TS}.dump.gz" > "$BACKUP_DIR/lailcs_${TS}.dump.gz.sha256"
gzip -t "$BACKUP_DIR/lailcs_${TS}.dump.gz"

# 3. 每周日备份另归档 4 周
if [ "$(date +%u)" = "7" ]; then
    cp "$BACKUP_DIR/lailcs_${TS}.dump.gz" "$ARCHIVE_DIR/"
    find "$ARCHIVE_DIR" -name "lailcs_*.gz" -mtime +28 -delete
fi

# 4. 每日备份保留 7 天
find "$BACKUP_DIR" -maxdepth 1 -name "lailcs_*.gz" -mtime +7 -delete
find "$BACKUP_DIR" -maxdepth 1 -name "*.sha256" -mtime +7 -delete

echo "[$(date '+%F %T')] backup OK: lailcs_${TS}.dump.gz ($(du -h "$BACKUP_DIR/lailcs_${TS}.dump.gz" | cut -f1))"
