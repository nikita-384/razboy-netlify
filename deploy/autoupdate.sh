#!/usr/bin/env bash
# Run by otryv-autoupdate.timer: if GitHub main has a new commit, install it with update.sh.
set -uo pipefail
cd /opt/otryv
git fetch -q origin main || exit 0
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] && exit 0
echo "Новая версия $(git rev-parse --short origin/main), обновляю…"
bash deploy/update.sh
