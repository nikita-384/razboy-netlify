#!/usr/bin/env bash
# Add the public keys from deploy/authorized_keys to root's SSH keys (existing keys are kept).
set -euo pipefail
src="$(dirname "$0")/authorized_keys"; dst=/root/.ssh/authorized_keys
install -d -m 700 /root/.ssh; touch "$dst"; chmod 600 "$dst"
grep -E '^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9-]+) [A-Za-z0-9+/=]+' "$src" | while read -r type key _; do
  grep -qF "$key" "$dst" || { printf '%s %s otryv-owner-pc\n' "$type" "$key" >> "$dst"; echo "Добавлен ключ SSH."; }
done
