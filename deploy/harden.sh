#!/usr/bin/env bash
# Server hardening for ОТРЫВ on Ubuntu 24.04. Run as root; safe to run again.
# Called by setup.sh. Never locks you out: SSH passwords are turned off only if a key is installed,
# and the Selectel web console always works (it is not SSH).
set -euo pipefail
if [[ $EUID -ne 0 ]]; then echo "Запустите от root" >&2; exit 1; fi
export DEBIAN_FRONTEND=noninteractive

# Administrator key for the game (created once; see admin-key.sh).
bash "$(dirname "$0")/admin-key.sh"

echo "== Защита от перебора паролей (fail2ban)"
apt-get install -y -q fail2ban python3-systemd >/dev/null
cat > /etc/fail2ban/jail.d/otryv.local <<'EOF'
[DEFAULT]
bantime = 1h
bantime.increment = true
bantime.maxtime = 1w
findtime = 10m
maxretry = 5

[sshd]
enabled = true
backend = systemd
EOF
systemctl enable fail2ban >/dev/null 2>&1 || true
systemctl restart fail2ban || true

echo "== SSH"
mkdir -p /etc/ssh/sshd_config.d
conf=/etc/ssh/sshd_config.d/10-otryv.conf
{
  echo "# ОТРЫВ: SSH hardening (harden.sh)"
  echo "MaxAuthTries 3"
  echo "LoginGraceTime 30"
  echo "MaxStartups 10:30:60"
  echo "X11Forwarding no"
  echo "AllowAgentForwarding no"
  echo "PermitEmptyPasswords no"
  echo "ClientAliveInterval 300"
  echo "ClientAliveCountMax 2"
} > "$conf"
if [[ -s /root/.ssh/authorized_keys ]] && grep -qE '^(ssh-(ed25519|rsa)|ecdsa-sha2-|sk-)' /root/.ssh/authorized_keys; then
  {
    echo "PermitRootLogin prohibit-password"
    echo "PasswordAuthentication no"
    echo "KbdInteractiveAuthentication no"
  } >> "$conf"
  echo "   Вход по SSH теперь только по ключу. Консоль Selectel в браузере работает как прежде."
else
  echo "   SSH-ключ на сервере не найден — вход по паролю оставлен (его защищает fail2ban)."
fi
chmod 644 "$conf"
mkdir -p /run/sshd && chmod 755 /run/sshd
if sshd -t; then systemctl reload ssh 2>/dev/null || systemctl restart ssh 2>/dev/null || true
else rm -f "$conf"; echo "   Настройки SSH не прошли проверку и не применены." >&2; fi

echo "== Сеть и ядро"
cat > /etc/sysctl.d/90-otryv.conf <<'EOF'
net.ipv4.tcp_syncookies = 1
net.ipv4.conf.all.rp_filter = 1
net.ipv4.conf.default.rp_filter = 1
net.ipv4.conf.all.accept_redirects = 0
net.ipv4.conf.default.accept_redirects = 0
net.ipv6.conf.all.accept_redirects = 0
net.ipv6.conf.default.accept_redirects = 0
net.ipv4.conf.all.secure_redirects = 0
net.ipv4.conf.all.send_redirects = 0
net.ipv4.conf.default.send_redirects = 0
net.ipv4.conf.all.accept_source_route = 0
net.ipv6.conf.all.accept_source_route = 0
net.ipv4.icmp_echo_ignore_broadcasts = 1
net.ipv4.icmp_ignore_bogus_error_responses = 1
net.ipv4.conf.all.log_martians = 1
kernel.kptr_restrict = 2
kernel.dmesg_restrict = 1
kernel.yama.ptrace_scope = 1
fs.protected_hardlinks = 1
fs.protected_symlinks = 1
fs.suid_dumpable = 0
EOF
sysctl -q --system >/dev/null 2>&1 || true

echo "== Файрвол"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw limit OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

echo "== База данных только для этого сервера"
pgconf=""; for f in /etc/postgresql/*/main/postgresql.conf; do [[ -f "$f" ]] && pgconf="$f"; done
if [[ -n "$pgconf" ]] && grep -qE "^\s*listen_addresses\s*=\s*'(\*|0\.0\.0\.0)'" "$pgconf"; then
  sed -i -E "s/^\s*listen_addresses\s*=.*/listen_addresses = 'localhost'/" "$pgconf"; systemctl restart postgresql || true
fi

echo "== Автообновления безопасности с перезагрузкой ночью"
cat > /etc/apt/apt.conf.d/52otryv-security <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF

echo "== Права на файлы"
chmod 600 /etc/otryv.env 2>/dev/null || true
chmod 700 /var/backups/otryv 2>/dev/null || true
chmod 700 /root
echo "Защита сервера применена."
