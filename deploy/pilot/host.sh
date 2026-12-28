#!/bin/bash
# Run from a root-owned, immutable release on the dedicated Ubuntu host.
set -euo pipefail
umask 077
base=/opt/nijomart
etc=/etc/nijomart
repo=restic/restic@sha256:4cf4a61ef9786f4de53e9de8c8f5c040f33830eb0a10bf3d614410ee2fcb6120
pg=postgres:16@sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084
fail(){ echo "$1" >&2; exit 1; }
[[ $EUID == 0 ]] || fail "Run as host administrator"
cd -P "$(dirname "$(readlink -f "$0")")/../.."
export PILOT_RELEASE="${PWD##*/}"
[[ $PILOT_RELEASE =~ ^[0-9a-f]{40}$ && $PWD == "$base/releases/$PILOT_RELEASE" ]] || fail "Use an installed release"
exec 9>/run/nijomart.lock
flock -w 30 9 || fail "Another pilot operation is running"
dc(){ docker compose -p nijomart-pilot --env-file "$etc/host.env" -f compose.pilot.yml "$@"; }
db(){ dc exec -T db "$@"; }
rest(){
  grep -Eq '^RESTIC_REPOSITORY=s3:https://[^ ]+' "$etc/restic.env" || fail "Dedicated HTTPS object storage required"
  docker run --rm -i --env-file "$etc/restic.env" "$repo" "$@"
}
heartbeat(){
  local target
  target=$(cat "$etc/$1.url")
  [[ $target =~ ^https://[a-zA-Z0-9./_~-]+$ ]] || fail "Invalid heartbeat URL"
  printf 'url = "%s"\n' "$target" | curl --config - --silent --fail --max-time 15 --output /dev/null
}
probe(){
  local origin code
  origin=$(dc exec -T backend printenv APP_BASE_URL)
  local args=(--retry 5 --retry-connrefused --retry-delay 2 --silent --max-time 15 --output /dev/null --write-out '%{http_code}' --cert "$etc/probe.pem" --key "$etc/probe.key")
  code=$(curl "${args[@]}" "$origin/")
  [[ $code == 200 ]] || fail "Storefront unavailable"
  code=$(curl "${args[@]}" "$origin/api/nijomart/auth/me")
  [[ $code == 401 ]] || fail "API bridge unexpected status"
  if curl --silent --max-time 10 --output /dev/null "$origin/"; then fail "Missing client certificate was accepted"; fi
  db pg_isready -h 127.0.0.1 -U postgres -d nijomart_pilot >/dev/null
  openssl x509 -checkend 604800 -noout -in "$etc/probe.pem" >/dev/null
  openssl x509 -checkend 604800 -noout -in "$etc/tls/fullchain.pem" >/dev/null
  [[ $(df -P /var/lib/docker | awk 'NR==2 {gsub(/%/,"",$5); print $5}') -lt 90 ]] || fail "Disk usage over threshold"
}
backup(){
  # Finish pg_dump before uploading. No partial snapshots on dump failure.
  scratch=$(mktemp -d /run/nijomart-dump.XXXXXX)
  trap 'rm -f -- "$scratch/pilot.dump"; rmdir -- "$scratch"' EXIT
  db pg_dump -U postgres -Fc -d nijomart_pilot >"$scratch/pilot.dump"
  db pg_restore --list <"$scratch/pilot.dump" >/dev/null
  rest backup --host nijomart-pilot --tag pilot --stdin --stdin-filename pilot.dump <"$scratch/pilot.dump"
  rest check </dev/null
  rm -f -- "$scratch/pilot.dump"
  rmdir -- "$scratch"
  trap - EXIT
}
restore_test(){
  cid=$(docker run --rm -d --network none --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD="$(openssl rand -hex 32)" "$pg")
  trap 'docker stop "$cid" >/dev/null' EXIT
  for _ in {1..60}; do
    if docker exec "$cid" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
    sleep 1
  done
  docker exec "$cid" createdb -U postgres restored
  rest dump --host nijomart-pilot --tag pilot latest /pilot.dump |
    docker exec -i "$cid" pg_restore --exit-on-error --no-owner --no-acl -U postgres -d restored
  docker exec "$cid" psql -XAtq -v ON_ERROR_STOP=1 -U postgres -d restored -c 'SELECT count(*) > 0 FROM schema_migrations; SELECT count(*) FROM users' | grep -qx t
  docker stop "$cid" >/dev/null
  trap - EXIT
}
case "${1:-}" in
  init-repository) rest init ;;
  monitor) probe; heartbeat monitor ;;
  backup)
    backup
    restore_test
    rest forget --tag pilot --host nijomart-pilot --keep-daily 7 --keep-weekly 4 --keep-monthly 3 --prune
    # Reclaim dead tuples and refresh planner statistics without deleting business records.
    db vacuumdb -U postgres --analyze --skip-locked -d nijomart_pilot
    heartbeat backup ;;
  restore-test) restore_test ;;
  deploy|rollback)
    [[ ! -L "$base/pending" ]] || fail "Inspect the failed release and database before retrying"
    [[ $(stat -c %a "$etc/host.env") == 600 ]] || fail "Protect host.env with mode 600"
    dc config --quiet
    if [[ $1 == deploy ]]; then
      dc build backend web
    else
      docker image inspect "nijomart-pilot-api:$PILOT_RELEASE" "nijomart-pilot-web:$PILOT_RELEASE" >/dev/null
      diff -qr "$base/current/supabase/migrations" supabase/migrations || fail "Migration set differs. Restore to a separate database before switching."
    fi
    dc config --format json | docker run --rm -i --network none \
      -v "$PWD/deploy/pilot/guard.mjs:/guard.mjs:ro" "nijomart-pilot-api:$PILOT_RELEASE" node /guard.mjs
    dc run --rm --no-deps edge caddy validate --config /etc/caddy/Caddyfile
    rest snapshots </dev/null >/dev/null
    if [[ -L "$base/current" ]]; then
      dc stop edge web backend
      backup
      restore_test
    elif docker volume inspect nijomart-pilot_data >/dev/null 2>&1; then
      # Compose validation can create an empty volume. Refuse any previously initialized data.
      docker run --rm --network none -v nijomart-pilot_data:/check:ro "$pg" test ! -f /check/PG_VERSION ||
        fail "Existing database without an active release. Inspect before recovery."
    fi
    ln -sfn "$PWD" "$base/pending"
    trap 'dc stop edge >/dev/null || true; echo "Release failed. Inspect pending migrations before recovery." >&2' EXIT
    dc up --no-build -d --wait --wait-timeout 200
    probe
    ln -sfn "$PWD" "$base/current"
    unlink "$base/pending"
    trap - EXIT
    echo "Verified release $PILOT_RELEASE" ;;
  *) fail "Usage: host.sh init-repository|deploy|rollback|monitor|backup|restore-test" ;;
esac
