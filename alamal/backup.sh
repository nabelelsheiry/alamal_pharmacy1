#!/usr/bin/env bash
# Nightly PostgreSQL backup. Schedule with cron, e.g.:  0 2 * * * /opt/al-amal/ops/backup.sh
# Copy the backups folder off the machine too (external disk or cloud): a backup on the same disk is not a backup.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
FILE="backups/alamal-$(date +%F-%H%M).sql.gz"
docker compose exec -T db pg_dump -U alamal -d alamal --no-owner | gzip > "$FILE"
[ -s "$FILE" ] || { echo "Backup is empty, aborting" >&2; rm -f "$FILE"; exit 1; }
find backups -name 'alamal-*.sql.gz' -mtime +14 -delete   # keep 14 days
echo "Backup written to $FILE"
