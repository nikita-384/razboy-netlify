#!/usr/bin/env bash
# First install of ОТРЫВ on a clean Ubuntu 24.04 server. Run as root:
#   bash /opt/otryv/deploy/setup.sh your-domain.ru
# Safe to run again: it keeps the existing database password and data.
set -euo pipefail

DOMAIN="${1:-}"
APP_DIR=/opt/otryv
ENV_FILE=/etc/otryv.env
NODE_MAJOR=22

if [[ $EUID -ne 0 ]]; then echo "Запустите от root: sudo bash $0 домен" >&2; exit 1; fi
if [[ ! "$DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ && ! "$DOMAIN" =~ ^xn--[a-z0-9.-]+$ ]]; then
  echo "Укажите домен латиницей, например: bash $0 otryv.ru" >&2; exit 1
fi
if [[ ! -f "$APP_DIR/server/vps.mjs" ]]; then echo "Не найден $APP_DIR. Сначала: git clone https://github.com/nikita-384/razboy-netlify.git $APP_DIR" >&2; exit 1; fi

echo "== Пакеты системы"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl git xz-utils postgresql caddy ufw unattended-upgrades

echo "== Подкачка (для серверов с 1 ГБ памяти)"
mem_mb=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
if [[ $mem_mb -lt 1800 ]] && ! swapon --show | grep -q .; then
  fallocate -l 1G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=1024
  chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== Node.js $NODE_MAJOR"
if ! command -v node >/dev/null || [[ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]]; then
  base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  tmp=$(mktemp -d)
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  file=$(grep -o "node-v[0-9.]*-linux-x64.tar.xz" "$tmp/SHASUMS256.txt" | head -1)
  curl -fsSL "$base/$file" -o "$tmp/$file"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)
  tar -xJf "$tmp/$file" -C /usr/local --strip-components=1
  rm -rf "$tmp"
fi
node --version

echo "== Пользователь и база данных"
id otryv >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin otryv
if [[ ! -f "$ENV_FILE" ]]; then
  pass=$(openssl rand -hex 24)
  sudo -u postgres psql -v ON_ERROR_STOP=1 -q -c "CREATE ROLE otryv LOGIN PASSWORD '$pass';" -c "CREATE DATABASE otryv OWNER otryv;"
  umask 077
  printf 'DATABASE_URL=postgresql://otryv:%s@127.0.0.1:5432/otryv\nPORT=3000\nHOST=127.0.0.1\nNODE_ENV=production\n' "$pass" > "$ENV_FILE"
  umask 022
fi
chmod 600 "$ENV_FILE"

echo "== Приложение"
cd "$APP_DIR"
npm ci --omit=dev --no-audit --no-fund
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
node server/vps.mjs --migrate-only

install -m 644 deploy/otryv.service /etc/systemd/system/otryv.service
systemctl daemon-reload
systemctl enable --now otryv
systemctl restart otryv

echo "== HTTPS (Caddy)"
sed "s/__DOMAIN__/$DOMAIN/g" deploy/Caddyfile > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
systemctl enable caddy
systemctl reload caddy || systemctl restart caddy

echo "== Резервные копии и обновления безопасности"
install -m 755 deploy/backup.sh /etc/cron.daily/otryv-backup
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== Файрвол"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

sleep 2
if curl -fsS http://127.0.0.1:3000/api/health -H "Host: $DOMAIN" >/dev/null; then
  echo "Готово. Игра: https://$DOMAIN  (сертификат HTTPS появится через минуту, если домен уже указывает на этот сервер)"
else
  echo "Сервис не ответил. Посмотрите журнал: journalctl -u otryv -n 50" >&2; exit 1
fi
