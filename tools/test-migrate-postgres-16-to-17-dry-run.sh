#!/usr/bin/env bash
# Seam test: tools/migrate-postgres-16-to-17.sh --dry-run against a seeded throwaway PG16 volume, with the real
# postgres/ image (TLS entrypoint, init script, pg_hba.conf) as the target. The image is PostgreSQL 18: its entrypoint
# passes ssl_groups, a PG18-only setting, so a PG17 build of it cannot start. The dry run does not check the target
# major version, so the restore is still exercised.
# Needs podman, network for the base images, and openssl for the script under test.
# Every resource it creates starts with $MIGTEST_PREFIX and is removed on exit. The script under test also
# creates and removes its own inventorymgr-pg16-snapshot-* volume; the test fails if one is left behind.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
P=${MIGTEST_PREFIX:-inventorymgr-migtest}
PG16=${PG16_IMAGE:-docker.io/library/postgres:16-alpine}
IMAGE="localhost/${P}-postgres-tls:test"
SRC="${P}-src"
WORK=$(mktemp -d "${HOME}/${P}-XXXXXX")
fail() { echo "FAIL: $*" >&2; exit 1; }
cleanup() {
  set +e
  podman rm -f "${P}-seed" > /dev/null 2>&1
  podman volume rm -f "$SRC" > /dev/null 2>&1
  podman image rm -f "$IMAGE" > /dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

podman build -q -t "$IMAGE" postgres > /dev/null

podman volume create --label inventorymgr.migration-dry-run=1 "$SRC" > /dev/null
podman run -d --name "${P}-seed" --network none -e POSTGRES_USER=inventorymgr -e POSTGRES_HOST_AUTH_METHOD=trust \
  -v "$SRC:/var/lib/postgresql/data" "$PG16" > /dev/null
for _ in $(seq 60); do
  podman exec "${P}-seed" pg_isready -U inventorymgr > /dev/null 2>&1 && break
  sleep 2
done
podman exec "${P}-seed" psql -X -U inventorymgr -d postgres -v ON_ERROR_STOP=1 \
  -c 'CREATE TABLE widgets(id int primary key); INSERT INTO widgets SELECT generate_series(1, 7);' > /dev/null
podman stop "${P}-seed" > /dev/null
podman rm "${P}-seed" > /dev/null

rc=0
TARGET_IMAGE=$IMAGE PG16_IMAGE=$PG16 bash tools/migrate-postgres-16-to-17.sh --dry-run "$SRC" > "$WORK/out.log" 2>&1 || rc=$?
grep -E 'DRY RUN PASSED|FATAL' "$WORK/out.log" || true
[[ $rc == 0 ]] || fail "dry run exited $rc"
grep -q 'DRY RUN PASSED' "$WORK/out.log" || fail "no DRY RUN PASSED line"
[[ -z $(podman volume ls -q --filter "name=${SRC}-pg17-") ]] || fail "scratch PG17 volume left behind"
[[ -z $(podman volume ls -q --filter "name=inventorymgr-pg16-snapshot-") ]] || fail "PG16 snapshot volume left behind"
[[ -z $(podman ps -a -q --filter "volume=$SRC") ]] || fail "container left on $SRC"
echo "PASS: 16-to-17 dry run restores into the real TLS-entrypoint image"
