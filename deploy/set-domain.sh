#!/usr/bin/env bash
# Move the game to a new domain. Run as root:  bash /opt/otryv/deploy/set-domain.sh otryvrun.ru
# The old address keeps working and redirects to the new one. HTTPS is issued automatically.
set -euo pipefail
NEW="${1:-}"
CADDY=/etc/caddy/Caddyfile
if [[ $EUID -ne 0 ]]; then echo "Запустите от root" >&2; exit 1; fi
if [[ ! "$NEW" =~ ^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$ && ! "$NEW" =~ ^xn--[a-z0-9.-]+$ ]]; then echo "Укажите домен латиницей, например: bash $0 otryvrun.ru" >&2; exit 1; fi
cd /opt/otryv

# The domain must already point here, otherwise the HTTPS certificate cannot be issued.
ip=$(curl -fsS -4 -m 10 https://api.ipify.org 2>/dev/null || hostname -I | awk '{print $1}')
dns=$(getent ahostsv4 "$NEW" | awk '{print $1}' | sort -u | tr '\n' ' ')
if [[ " $dns " != *" $ip "* ]]; then
  echo "Домен $NEW пока указывает на: ${dns:-никуда}. Нужно: $ip."
  echo "Проверьте A-запись у регистратора (@ → $ip) и повторите через 15–30 минут."
  exit 1
fi

old=$(grep -oE '^[a-z0-9][a-z0-9.-]*\.[a-z]{2,} \{' "$CADDY" 2>/dev/null | grep -v '^www\.' | head -1 | cut -d' ' -f1 || true)
olds=$( { [[ -n "$old" && "$old" != "$NEW" ]] && echo "$old"; sed -n '/^# Старые адреса/,$p' "$CADDY" 2>/dev/null | grep -oE '^[a-z0-9][a-z0-9.-]*\.[a-z]{2,} \{' | cut -d' ' -f1; } | grep -vx "$NEW" | sort -u || true)

tmp=$(mktemp)
sed "s/__DOMAIN__/$NEW/g" deploy/Caddyfile > "$tmp"
if [[ -n "$olds" ]]; then
  printf '\n# Старые адреса: перенаправляются на основной домен\n' >> "$tmp"
  for d in $olds; do printf '%s {\n\tredir https://%s{uri} permanent\n}\n' "$d" "$NEW" >> "$tmp"; done
fi
caddy validate --config "$tmp" --adapter caddyfile >/dev/null
cp "$CADDY" "$CADDY.bak" 2>/dev/null || true
install -m 644 "$tmp" "$CADDY"; rm -f "$tmp"
systemctl reload caddy

echo "Ждём сертификат HTTPS…"
for i in $(seq 1 30); do
  if curl -fsS -m 5 "https://$NEW/api/health" >/dev/null 2>&1; then echo "Готово. Игра: https://$NEW"; exit 0; fi
  sleep 3
done
echo "Домен подключён, но HTTPS ещё не готов. Откройте https://$NEW через пару минут."
