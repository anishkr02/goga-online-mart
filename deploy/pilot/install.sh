#!/bin/bash
# Ubuntu 24.04, dedicated clean VM, reviewed checkout, run as root.
set -euo pipefail
umask 077
[[ $EUID == 0 ]] || { echo "Run as administrator"; exit 1; }
cd "$(dirname "$0")/../.."
base=/opt/nijomart
etc=/etc/nijomart
case "${1:-}" in
  bootstrap)
    . /etc/os-release
    [[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || { echo "Expected Ubuntu 24.04"; exit 1; }
    apt-get update
    apt-get install -y docker.io docker-compose-v2 git ca-certificates curl openssl util-linux
    systemctl enable --now docker
    docker compose version
    install -d -m 700 "$etc" "$etc/tls" "$base/releases"
    if [[ ! -e "$etc/host.env" ]]; then
      while IFS= read -r line; do
        case "$line" in
          PILOT_POSTGRES_PASSWORD=|PILOT_DB_PASSWORD=|OTP_PEPPER=|AUTH_TOKEN_PEPPER=|ADMIN_TOTP_KEY=|NIJOMART_BRIDGE_IP_SECRET=)
            printf '%s%s\n' "$line" "$(openssl rand -hex 32)" ;;
          *) printf '%s\n' "$line" ;;
        esac
      done <deploy/pilot/host.env.example >"$etc/host.env"
    fi
    if [[ ! -e "$etc/restic.env" ]]; then
      cp deploy/pilot/restic.env.example "$etc/restic.env"
      printf 'RESTIC_PASSWORD=%s\n' "$(openssl rand -hex 32)" >>"$etc/restic.env"
    fi
    echo "Complete the private configuration and escrow keys before deploying." ;;
  stage)
    rev=$(git rev-parse --verify HEAD)
    dest=$base/releases/$rev
    [[ -z $(git status --porcelain) && ! -e $dest ]] || { echo "Use a clean checkout and new commit"; exit 1; }
    tmp=$(mktemp -d "$base/releases/.staging.XXXXXXXX")
    git archive "$rev" | (umask 022; tar -x -C "$tmp" --no-same-permissions)
    mv -T "$tmp" "$dest"
    echo "$dest" ;;
  schedule)
    [[ -L $base/current ]] || exit 1
    for job in monitor backup; do
      bash "$base/current/deploy/pilot/host.sh" "$job"
    done
    install -m 644 deploy/pilot/nijomart@.service deploy/pilot/nijomart-monitor.timer deploy/pilot/nijomart-backup.timer /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now nijomart-monitor.timer nijomart-backup.timer ;;
  *) echo "Usage: install.sh bootstrap|stage|schedule"; exit 1 ;;
esac
