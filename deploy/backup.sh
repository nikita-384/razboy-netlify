#!/usr/bin/env bash
# Daily database backup, keeps 7 days. Installed as /etc/cron.daily/otryv-backup.
set -euo pipefail
DIR=/var/backups/otryv
mkdir -p "$DIR"; chmod 700 "$DIR"
sudo -u postgres pg_dump --no-owner otryv | gzip > "$DIR/otryv-$(date +%F).sql.gz"
find "$DIR" -name 'otryv-*.sql.gz' -mtime +7 -delete
