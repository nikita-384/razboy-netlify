#!/usr/bin/env bash
# Update ОТРЫВ to the latest version from GitHub. Run as root: bash /opt/otryv/deploy/update.sh
set -euo pipefail
cd /opt/otryv
git pull --ff-only
npm ci --omit=dev --no-audit --no-fund
install -m 644 deploy/otryv.service /etc/systemd/system/otryv.service
systemctl daemon-reload
systemctl restart otryv   # migrations run on start
sleep 2
curl -fsS http://127.0.0.1:3000/api/health && echo && echo "Обновлено."
