#!/usr/bin/env bash
# Update ОТРЫВ to the latest version from GitHub. Run as root: bash /opt/otryv/deploy/update.sh
set -euo pipefail
cd /opt/otryv
git pull --ff-only
npm ci --omit=dev --no-audit --no-fund
install -m 644 deploy/otryv.service /etc/systemd/system/otryv.service
install -m 644 deploy/otryv-autoupdate.service /etc/systemd/system/otryv-autoupdate.service
install -m 644 deploy/otryv-autoupdate.timer /etc/systemd/system/otryv-autoupdate.timer
systemctl daemon-reload
systemctl enable --now otryv-autoupdate.timer
bash deploy/admin-key.sh
systemctl restart otryv   # migrations run on start
# Keep the HTTPS config and server protection in step with the repository.
domain=$(grep -oE '^[a-z0-9][a-z0-9.-]*\.[a-z]{2,} \{' /etc/caddy/Caddyfile 2>/dev/null | grep -v '^www\.' | head -1 | cut -d' ' -f1 || true)
if [[ -n "$domain" ]]; then
  sed "s/__DOMAIN__/$domain/g" deploy/Caddyfile > /tmp/otryv-Caddyfile
  sed -n '/^# Старые адреса/,$p' /etc/caddy/Caddyfile | sed '1s/^/\n/' >> /tmp/otryv-Caddyfile || true
  if caddy validate --config /tmp/otryv-Caddyfile --adapter caddyfile >/dev/null 2>&1; then
    install -m 644 /tmp/otryv-Caddyfile /etc/caddy/Caddyfile && systemctl reload caddy
  fi
  rm -f /tmp/otryv-Caddyfile
fi
bash deploy/harden.sh
sleep 2
curl -fsS http://127.0.0.1:3000/api/health && echo && echo "Обновлено."
