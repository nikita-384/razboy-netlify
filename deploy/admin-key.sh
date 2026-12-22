#!/usr/bin/env bash
# Create the administrator key once (circles, hand-drawn zones and test mode need it).
# It is stored only in /etc/otryv.env (root-only); show it with:  grep OTRYV_ADMIN_KEY /etc/otryv.env
set -euo pipefail
ENV_FILE=/etc/otryv.env
[[ -f "$ENV_FILE" ]] || exit 0
if ! grep -q '^OTRYV_ADMIN_KEY=' "$ENV_FILE"; then
  key=$(head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n')
  printf 'OTRYV_ADMIN_KEY=%s\n' "$key" >> "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  systemctl restart otryv 2>/dev/null || true
  echo "Создан ключ администратора. Посмотреть: grep OTRYV_ADMIN_KEY $ENV_FILE"
fi
