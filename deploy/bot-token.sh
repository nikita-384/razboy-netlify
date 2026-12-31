#!/usr/bin/env bash
# Connect the Telegram sign-up bot: asks for the token from @BotFather (input is hidden)
# and stores it only in /etc/otryv.env (root-only). Run as root:  bash /opt/otryv/deploy/bot-token.sh
set -euo pipefail
ENV_FILE=/etc/otryv.env
[[ $EUID -eq 0 ]] || { echo "Запустите от root: sudo bash $0"; exit 1; }
read -rsp "Вставьте токен бота от @BotFather и нажмите Enter: " token; echo
[[ "$token" =~ ^[0-9]{5,15}:[A-Za-z0-9_-]{30,50}$ ]] || { echo "Это не похоже на токен бота. Ничего не изменено."; exit 1; }
tmp=$(mktemp); grep -v '^TELEGRAM_BOT_TOKEN=' "$ENV_FILE" > "$tmp" || true
printf 'TELEGRAM_BOT_TOKEN=%s\n' "$token" >> "$tmp"
grep -q '^TELEGRAM_CHANNEL=' "$tmp" || printf 'TELEGRAM_CHANNEL=@otryvgame\n' >> "$tmp"
install -m 600 -o root -g root "$tmp" "$ENV_FILE"; rm -f "$tmp"
systemctl restart otryv; sleep 3
journalctl -u otryv -n 20 --no-pager | grep -E 'OTRYV bot' | tail -3 || true
echo "Готово. Если выше написано «running as @…» — бот работает."
