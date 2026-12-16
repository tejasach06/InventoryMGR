#!/usr/bin/env bash
# PostgreSQL 17 -> 18 upgrade of the bundled database volume.
#
#   tools/migrate-postgres-17-to-18.sh --dry-run VOLUME   rehearse on a throwaway volume
#   tools/migrate-postgres-17-to-18.sh --confirm          real upgrade, rootless Quadlet owner
#   tools/migrate-postgres-17-to-18.sh                    print this plan and exit 2, no action
#
# Order in both modes: snapshot the stopped PG17 volume read-only, dump it, verify
# the backup, restore it into an isolated PG18 volume and compare databases,
# per-table row counts and the alembic_version head. Only --confirm then repoints
# the Quadlet database unit; it never deletes or reuses the PG17 volume.
# --dry-run never touches systemd, never changes the source volume, and refuses
# any volume that lacks the label inventorymgr.migration-dry-run=1 (create one
# with: podman volume create --label inventorymgr.migration-dry-run=1 NAME).
# TARGET_IMAGE (default localhost/inventorymgr-postgres:latest) and, for
# --dry-run only, PG17_IMAGE may be overridden from the environment.
set +x
set -euo pipefail
umask 077

log() { printf '[migrate] %s\n' "$*" >&2; }
die() { log "FATAL: $*"; exit 1; }
usage() { sed -n '2,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2; exit 2; }

REAL=0
DRY_VOLUME=
case "${1:-}" in
  --confirm) [[ $# == 1 ]] || usage; REAL=1 ;;
  --dry-run) [[ $# == 2 && -n $2 ]] || usage; DRY_VOLUME=$2 ;;
  *) usage ;;
esac
SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
GEN_DB_CERTS="${SCRIPT_DIR}/gen-db-certs.sh"

required=(podman mktemp cp cmp sha256sum)
if (( REAL )); then
  required+=(systemctl flock)
else
  required+=(openssl)
  [[ -f "$GEN_DB_CERTS" ]] || die "Required certificate helper not found: $GEN_DB_CERTS"
fi
for command in "${required[@]}"; do
  command -v "$command" >/dev/null || die "Required command unavailable: $command"
done

TARGET_IMAGE=${TARGET_IMAGE:-localhost/inventorymgr-postgres:latest}
PG17_IMAGE=${PG17_IMAGE:-docker.io/library/postgres:17-alpine@sha256:69bacad2d537e24ac7f3e54cf875c3f0c2e8a985a40db3f63d27ab777748cd67}
QUADLET_DIR="${HOME}/.config/containers/systemd"
NEW_VOLUME=inventorymgr-pgdata-pg18
OVERRIDE_DIR="${QUADLET_DIR}/inventorymgr-db.container.d"
OVERRIDE="${OVERRIDE_DIR}/99-pg18-migration.conf"
podman image exists "$TARGET_IMAGE" || die "Build $TARGET_IMAGE first with just build-prod."
if (( REAL )); then
  [[ -f "${QUADLET_DIR}/inventorymgr-db.container" ]] || die "Expected user database Quadlet not found."
  [[ ! -e "$OVERRIDE" && ! -L "$OVERRIDE" ]] || die "Migration override already exists; review the previous run before retrying."
  exec 9>"${QUADLET_DIR}/.inventorymgr-pg-migration.lock"
  flock -n 9 || die "Another migration holds the maintenance lock."
fi
BACKUP_DIR=$(mktemp -d "${HOME}/inventorymgr-pg-migration-XXXXXXXX")
DUMP_FILE="${BACKUP_DIR}/inventorymgr-full.sql"
SUFFIX=${BACKUP_DIR##*-}
SNAPSHOT_VOLUME="inventorymgr-pg17-snapshot-${SUFFIX}"
BOOTSTRAP="inventorymgr_migrate_${SUFFIX}"
BOOTSTRAP="${BOOTSTRAP//-/_}"
DB_STOPPED=0
CONFIG_OWNED=0
SNAPSHOT_OWNED=0
TARGET_OWNED=0
COMMITTED=0
SUCCESS=0
ACTIVE_SERVICES=()
MASKED_SERVICES=()
CIDFILES=()
LABEL=()
TLS_DIR=
TLS_ARGS=()

write_override() {
  local image=$1 volume=$2
  printf '[Container]\nImage=%s\nVolume=\nVolume=%s:/var/lib/postgresql/data\n' "$image" "$volume" > "${BACKUP_DIR}/override.next"
  mv "${BACKUP_DIR}/override.next" "$OVERRIDE"
}

# A fresh initdb start reports ready twice: the temporary init server first, then
# the real one. Callers on a fresh volume pass 2 so nothing runs against the former.
wait_ready() {
  local container=$1 user=$2 starts=${3:-1} i
  for ((i=0; i<60; i++)); do
    if (( $(podman logs "$container" 2>&1 | grep -c 'database system is ready to accept connections') >= starts )) &&
       podman exec "$container" pg_isready -U "$user" -d postgres >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# Stop gracefully first so a target volume is shut down cleanly before it is reused.
remove_owned_containers() {
  local cidfile cid failed=0
  for cidfile in "${CIDFILES[@]}"; do
    [[ -s "$cidfile" ]] || continue
    IFS= read -r cid < "$cidfile" || [[ -n "$cid" ]] || { failed=1; continue; }
    if [[ "$cid" =~ ^[a-f0-9]{12,64}$ ]]; then
      if podman container exists "$cid"; then
        podman stop --time 60 "$cid" >> "${BACKUP_DIR}/cleanup.log" 2>&1 || true
        podman rm -f "$cid" >> "${BACKUP_DIR}/cleanup.log" 2>&1 || failed=1
      else
        [[ $? == 1 ]] || failed=1
      fi
    else
      failed=1
    fi
  done
  return "$failed"
}

resume_writers() {
  local service
  for service in "${MASKED_SERVICES[@]}"; do
    systemctl --user unmask --runtime "$service" >> "${BACKUP_DIR}/services.log" 2>&1 || return 1
  done
  for service in "${ACTIVE_SERVICES[@]}"; do
    systemctl --user start "$service" >> "${BACKUP_DIR}/services.log" 2>&1 || return 1
  done
}

finish() {
  local status=$? recovered=1
  trap - EXIT INT TERM
  set +e
  remove_owned_containers || { log "Owned container cleanup failed; inspect private cleanup.log and *.cid files."; status=1; }
  if (( SNAPSHOT_OWNED )); then
    podman volume rm "$SNAPSHOT_VOLUME" >> "${BACKUP_DIR}/cleanup.log" 2>&1 || {
      log "Owned PG17 snapshot cleanup failed; original and target volumes remain untouched."
      status=1
    }
  fi
  if (( ! REAL )); then
    # The rehearsal owns its scratch PG18 volume; a real run never deletes it.
    if (( TARGET_OWNED )); then
      podman volume rm "$NEW_VOLUME" >> "${BACKUP_DIR}/cleanup.log" 2>&1 || { log "Owned scratch PG18 volume cleanup failed: $NEW_VOLUME"; status=1; }
    fi
  elif (( ! SUCCESS && ! COMMITTED )); then
    if (( DB_STOPPED )); then
      systemctl --user stop inventorymgr-db.service >> "${BACKUP_DIR}/services.log" 2>&1 || recovered=0
    fi
    if (( CONFIG_OWNED )); then
      cp "${BACKUP_DIR}/pg17-recovery.conf" "$OVERRIDE" || recovered=0
      systemctl --user daemon-reload >> "${BACKUP_DIR}/services.log" 2>&1 || recovered=0
    fi
    if (( DB_STOPPED && recovered )); then
      systemctl --user start inventorymgr-db.service >> "${BACKUP_DIR}/services.log" 2>&1 &&
        wait_ready inventorymgr-db inventorymgr || recovered=0
    fi
    if (( recovered )); then
      resume_writers || { log "Recovery could not resume every originally active service."; status=1; }
    else
      log "PG17 recovery failed; writers remain masked. Use the saved recovery config before unmasking."
    fi
    log "No cutover committed. PG17 volume preserved; any PG18 volume is unapproved staging data."
  elif (( REAL && ! SUCCESS )); then
    log "PG18 cutover committed; do NOT roll back automatically after writers may have resumed."
  fi
  if [[ -n "$TLS_DIR" && -d "$TLS_DIR" ]]; then
    rm -rf "$TLS_DIR"
  fi
  if rmdir "$BACKUP_DIR" 2>/dev/null; then
    :  # refused before doing any work: nothing to keep
  else
    log "Private evidence, backup and recovery instructions: $BACKUP_DIR"
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if (( REAL )); then
  # Do not inspect environment variables or secret data. Podman passes the existing
  # secret as a file; neither the shell nor command arguments contain its contents.
  systemctl --user is-active --quiet inventorymgr-db.service || die "Database service must be running PG17."
  SOURCE_IMAGE=$(podman inspect inventorymgr-db --format '{{.Image}}')
  SOURCE_VERSION=$(podman exec inventorymgr-db psql -X -U inventorymgr -d postgres -At -v ON_ERROR_STOP=1 -c 'SHOW server_version_num;' 2> "${BACKUP_DIR}/source.log")
  [[ "$SOURCE_VERSION" =~ ^17[0-9]{4}$ ]] || die "Running database is not PostgreSQL 17."
  SOURCE_VOLUME=$(podman inspect inventorymgr-db --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}')
  [[ -n "$SOURCE_VOLUME" && "$SOURCE_VOLUME" != "$NEW_VOLUME" ]] || die "Unexpected source mount; refusing migration."
  for secret in inventorymgr-postgres-password inventorymgr-db-server-crt inventorymgr-db-server-key; do
    podman secret inspect "$secret" >/dev/null 2>&1 || die "Required Podman secret unavailable: $secret."
  done
  TLS_ARGS=(
    --secret inventorymgr-db-server-crt,type=mount,target=db_server_crt
    --secret inventorymgr-db-server-key,type=mount,target=db_server_key
  )
else
  SOURCE_IMAGE=$PG17_IMAGE
  SOURCE_VOLUME=$DRY_VOLUME
  NEW_VOLUME="${SOURCE_VOLUME}-pg18-${SUFFIX}"
  LABEL=(--label inventorymgr.migration-dry-run=1)
  podman volume exists "$SOURCE_VOLUME" || die "Dry-run volume not found: $SOURCE_VOLUME"
  [[ $(podman volume inspect "$SOURCE_VOLUME" --format '{{index .Labels "inventorymgr.migration-dry-run"}}') == 1 ]] ||
    die "Refusing $SOURCE_VOLUME: dry runs only accept volumes labelled inventorymgr.migration-dry-run=1."
  [[ -z $(podman ps -a -q --filter "volume=$SOURCE_VOLUME") ]] || die "A container still uses $SOURCE_VOLUME; stop and remove it first."
fi
for volume in "$NEW_VOLUME" "$SNAPSHOT_VOLUME"; do
  if podman volume exists "$volume"; then
    die "Staging volume already exists: $volume. Review it; this script never deletes prior staging."
  else
    [[ $? == 1 ]] || die "Could not establish staging-volume absence."
  fi
done

if (( REAL )); then
  for service in inventorymgr-backend.service inventorymgr-frontend.service; do
    state=$(systemctl --user show "$service" -p ActiveState --value)
    case "$state" in
      active) ACTIVE_SERVICES+=("$service") ;;
      inactive|failed) ;;
      *) die "Service is transitioning; wait before retrying: $service" ;;
    esac
    enabled=$(systemctl --user is-enabled "$service" 2>/dev/null || true)
    [[ "$enabled" != masked && "$enabled" != masked-runtime ]] || die "Service is already masked: $service"
  done
  printf '%s\n' "${ACTIVE_SERVICES[@]}" > "${BACKUP_DIR}/originally-active-services"
  printf '%s\n' "$SOURCE_IMAGE" > "${BACKUP_DIR}/source-image"
  printf '[Container]\nImage=%s\nVolume=\nVolume=%s:/var/lib/postgresql/data\n' "$SOURCE_IMAGE" "$SOURCE_VOLUME" > "${BACKUP_DIR}/pg17-recovery.conf"
  cat > "${BACKUP_DIR}/RECOVERY.txt" <<EOF
Before writers resume, recovery is safe: stop inventorymgr-db.service; install
pg17-recovery.conf at $OVERRIDE; daemon-reload; start inventorymgr-db.service.
Wait for PG17 readiness, then unmask --runtime both application services and start
ONLY services listed in originally-active-services (all systemctl commands --user).
After PG18 writers resume, stop writers and reconcile new data before any rollback.
Never mount PG17 with a PG18 image. Do not delete either volume before review.
Backup of the whole cluster (restorable into PG17 or PG18): $DUMP_FILE
Original PG17 volume: $SOURCE_VOLUME
PG18 staging/promoted volume: $NEW_VOLUME
EOF

  # Pin the real PG17 image for recovery even when the freshly built tag already
  # names PG18. This override is kept on failure rather than restoring an unsafe tag.
  mkdir -p "$OVERRIDE_DIR"
  CONFIG_OWNED=1
  cp "${BACKUP_DIR}/pg17-recovery.conf" "$OVERRIDE"
  systemctl --user daemon-reload >> "${BACKUP_DIR}/services.log" 2>&1
  log "Freezing application writers before snapshot or dump."
  for service in inventorymgr-frontend.service inventorymgr-backend.service; do
    MASKED_SERVICES+=("$service")
    systemctl --user mask --runtime "$service" >> "${BACKUP_DIR}/services.log" 2>&1
    systemctl --user stop "$service" >> "${BACKUP_DIR}/services.log" 2>&1
  done
  DB_STOPPED=1
  systemctl --user stop inventorymgr-db.service >> "${BACKUP_DIR}/services.log" 2>&1
  [[ $(podman inspect inventorymgr-db --format '{{.State.Running}}' 2>/dev/null || true) != true ]] || die "Source database still running."
fi

# A stopped, read-only source mount is copied to an owned isolated snapshot.
# PG17 recovery/WAL and dump activity therefore never modify the original volume.
SNAPSHOT_OWNED=1
podman volume create "${LABEL[@]}" "$SNAPSHOT_VOLUME" >> "${BACKUP_DIR}/containers.log" 2>&1
CIDFILES+=("${BACKUP_DIR}/copy.cid")
podman run --cidfile "${BACKUP_DIR}/copy.cid" --network none \
  -v "${SOURCE_VOLUME}:/from:ro" -v "${SNAPSHOT_VOLUME}:/to" \
  --entrypoint /bin/sh "$SOURCE_IMAGE" -c 'cp -a /from/. /to/' >> "${BACKUP_DIR}/containers.log" 2>&1
CIDFILES+=("${BACKUP_DIR}/source.cid")
podman run -d --cidfile "${BACKUP_DIR}/source.cid" --network none \
  -v "${SNAPSHOT_VOLUME}:/var/lib/postgresql/data" "$SOURCE_IMAGE" >> "${BACKUP_DIR}/containers.log" 2>&1
SOURCE_CID=$(< "${BACKUP_DIR}/source.cid")
wait_ready "$SOURCE_CID" inventorymgr || die "Isolated PG17 snapshot did not become ready."
[[ $(podman exec "$SOURCE_CID" psql -X -U inventorymgr -d postgres -At -c 'SHOW server_version_num;') =~ ^17[0-9]{4}$ ]] ||
  die "Snapshot is not PostgreSQL 17."

# Per database: row count of every table, partitioned table and materialized view,
# plus the alembic_version head, so the migration chain is compared with the data.
manifest() {
  local container=$1 prefix=$2 database
  podman exec "$container" psql -X -U inventorymgr -d postgres -At -v ON_ERROR_STOP=1 \
    -c 'SELECT datname FROM pg_database WHERE datallowconn AND NOT datistemplate ORDER BY datname COLLATE "C";' \
    > "${prefix}.databases" 2>> "${BACKUP_DIR}/validation.log" || return 1
  [[ -s "${prefix}.databases" ]] || return 1
  while IFS= read -r database; do
    [[ "$database" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ ]] || return 1
    podman exec -i "$container" psql -X -U inventorymgr --dbname="$database" -At -v ON_ERROR_STOP=1 \
      > "${prefix}.${database}.counts" 2>> "${BACKUP_DIR}/validation.log" <<'SQL' || return 1
SELECT format('SELECT %L, count(*) FROM %I.%I;',
              quote_ident(n.nspname) || '.' || quote_ident(c.relname), n.nspname, c.relname)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname !~ '^pg_toast'
ORDER BY n.nspname COLLATE "C", c.relname COLLATE "C"
\gexec
SELECT 'SELECT ''alembic_head'', version_num FROM public.alembic_version ORDER BY 2;'
WHERE to_regclass('public.alembic_version') IS NOT NULL
\gexec
SQL
  done < "${prefix}.databases"
}

manifest "$SOURCE_CID" "${BACKUP_DIR}/source" || die "Source data manifest failed."

log "Dumping isolated PG17 snapshot; application writers remain stopped."
podman exec "$SOURCE_CID" pg_dumpall -U inventorymgr --quote-all-identifiers > "$DUMP_FILE" 2> "${BACKUP_DIR}/dump.log"
# Backup gate: complete, checksummed and naming every database. Nothing below
# changes the database service until this passes and the restore test succeeds.
[[ -s "$DUMP_FILE" ]] || die "Logical dump is empty."
tail -n 5 "$DUMP_FILE" | grep -q '^-- PostgreSQL database cluster dump complete' || die "Logical dump is truncated (no completion trailer)."
while IFS= read -r database; do
  grep -Eq "^\\\\connect \"?${database}\"?\$" "$DUMP_FILE" || die "Backup does not contain database: $database"
done < "${BACKUP_DIR}/source.databases"
(cd "$BACKUP_DIR" && sha256sum inventorymgr-full.sql > inventorymgr-full.sql.sha256 && sha256sum -c --quiet inventorymgr-full.sql.sha256) ||
  die "Backup checksum verification failed."
log "Backup verified: $DUMP_FILE ($(wc -c < "$DUMP_FILE") bytes, sha256 recorded)."

ROLE_EXISTS=$(podman exec "$SOURCE_CID" psql -X -U inventorymgr -d postgres -At -v ON_ERROR_STOP=1 \
  -c "SELECT 1 FROM pg_roles WHERE rolname = '$BOOTSTRAP';" 2>> "${BACKUP_DIR}/source.log")
[[ -z "$ROLE_EXISTS" ]] || die "Temporary bootstrap role collides with a source role."
TARGET_OWNED=1
podman volume create "${LABEL[@]}" "$NEW_VOLUME" >> "${BACKUP_DIR}/containers.log" 2>&1
CIDFILES+=("${BACKUP_DIR}/target.cid")
if (( REAL )); then
  AUTH=(--secret inventorymgr-postgres-password,target=pg-migration-password -e POSTGRES_PASSWORD_FILE=/run/secrets/pg-migration-password)
else
  AUTH=(-e POSTGRES_HOST_AUTH_METHOD=trust -e APP_DB_PASSWORD=unused)  # no network, throwaway data: no credential
  TLS_DIR="${BACKUP_DIR}/tls"
  bash "$GEN_DB_CERTS" "$TLS_DIR" >> "${BACKUP_DIR}/containers.log" 2>&1 || die "Could not generate throwaway TLS certificates."
  TLS_ARGS=(
    -v "${TLS_DIR}/server.crt:/run/secrets/db_server_crt:ro"
    -v "${TLS_DIR}/server.key:/run/secrets/db_server_key:ro"
  )
fi
# APP_DB_USER=bootstrap stops the image's init script creating inventorymgr_app,
# which the restored dump creates itself.
podman run -d --cidfile "${BACKUP_DIR}/target.cid" --network none "${AUTH[@]}" "${TLS_ARGS[@]}" \
  -e "POSTGRES_USER=$BOOTSTRAP" -e POSTGRES_DB=postgres -e "APP_DB_USER=$BOOTSTRAP" \
  -v "${NEW_VOLUME}:/var/lib/postgresql/data" "$TARGET_IMAGE" >> "${BACKUP_DIR}/containers.log" 2>&1
TARGET_CID=$(< "${BACKUP_DIR}/target.cid")
wait_ready "$TARGET_CID" "$BOOTSTRAP" 2 || die "Isolated PG18 did not become ready."
[[ $(podman exec "$TARGET_CID" psql -X -U "$BOOTSTRAP" -d postgres -At -c 'SHOW server_version_num;') =~ ^18[0-9]{4}$ ]] ||
  die "Target image is not PostgreSQL 18."
log "Restoring with SQL errors fatal; no promotion on incomplete restore."
podman exec -i "$TARGET_CID" psql -X -U "$BOOTSTRAP" -d postgres -v ON_ERROR_STOP=1 \
  < "$DUMP_FILE" > "${BACKUP_DIR}/restore.log" 2>&1
manifest "$TARGET_CID" "${BACKUP_DIR}/target" || die "Target data manifest failed."
# Compare the source manifest with a later one: database list, every table's row
# count and the alembic_version head.
compare_manifest() {
  local prefix=$1 database
  cmp -s "${BACKUP_DIR}/source.databases" "${BACKUP_DIR}/${prefix}.databases" || die "Database lists differ ($prefix); refusing promotion."
  while IFS= read -r database; do
    cmp -s "${BACKUP_DIR}/source.${database}.counts" "${BACKUP_DIR}/${prefix}.${database}.counts" || die "Table counts differ ($prefix); refusing promotion."
  done < "${BACKUP_DIR}/source.databases"
}
compare_manifest target
while IFS= read -r database; do
  sed "s/^/[${database}] /" "${BACKUP_DIR}/target.${database}.counts" >&2
done < "${BACKUP_DIR}/source.databases"
log "Row counts and alembic_version head match across $(wc -l < "${BACKUP_DIR}/source.databases") databases."
# Separate bootstrap identity avoids pg_dumpall's CREATE ROLE collision. Retain
# its initdb-owned objects and remove its password and login. PostgreSQL requires
# the bootstrap role to keep SUPERUSER, so it stays a login-less superuser.
podman exec "$TARGET_CID" psql -X -U inventorymgr -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER ROLE \"$BOOTSTRAP\" NOLOGIN PASSWORD NULL;" \
  >> "${BACKUP_DIR}/restore.log" 2>&1 || die "Could not lock the bootstrap role; see restore.log."
TARGET_IMAGE_ID=$(podman inspect "$TARGET_CID" --format '{{.Image}}')
remove_owned_containers || die "Could not remove owned migration containers before cutover."

# Reopen the cleanly stopped target volume as the service will, and compare again.
CIDFILES+=("${BACKUP_DIR}/reopen.cid")
podman run -d --cidfile "${BACKUP_DIR}/reopen.cid" --network none "${TLS_ARGS[@]}" \
  -v "${NEW_VOLUME}:/var/lib/postgresql/data" "$TARGET_IMAGE_ID" >> "${BACKUP_DIR}/containers.log" 2>&1
REOPEN_CID=$(< "${BACKUP_DIR}/reopen.cid")
wait_ready "$REOPEN_CID" inventorymgr || die "Target volume did not reopen after a clean shutdown."
manifest "$REOPEN_CID" "${BACKUP_DIR}/reopen" || die "Reopened data manifest failed."
compare_manifest reopen
remove_owned_containers || die "Could not remove owned migration containers before cutover."
log "Target volume reopened cleanly with identical counts."

if (( ! REAL )); then
  SUCCESS=1
  log "DRY RUN PASSED. $SOURCE_VOLUME was only read; scratch volumes and containers are removed."
  exit 0
fi

log "Validated restore; switching only the database Quadlet image and volume."
write_override "$TARGET_IMAGE_ID" "$NEW_VOLUME"
systemctl --user daemon-reload >> "${BACKUP_DIR}/services.log" 2>&1
systemctl --user start inventorymgr-db.service >> "${BACKUP_DIR}/services.log" 2>&1
wait_ready inventorymgr-db inventorymgr || die "Promoted database did not become ready; reverting before releasing writers."
PROMOTED_VOLUME=$(podman inspect inventorymgr-db --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}')
[[ "$PROMOTED_VOLUME" == "$NEW_VOLUME" ]] || die "Quadlet did not select the validated target volume."
PROMOTED_VERSION=$(podman exec inventorymgr-db psql -X -U inventorymgr -d postgres -At -v ON_ERROR_STOP=1 \
  -c 'SHOW server_version_num;' 2>> "${BACKUP_DIR}/validation.log")
[[ "$PROMOTED_VERSION" =~ ^18[0-9]{4}$ ]] || die "Promoted service is not PostgreSQL 18."
# The irreversible boundary is writer release, not starting the isolated target.
COMMITTED=1
resume_writers || die "PG18 is promoted but some originally active application services did not resume; do not roll back without reconciling writes."
SUCCESS=1
log "SUCCESS. Originally active services resumed. PG17 and PG18 volumes both retained."
log "Do not delete either volume, the override, or the private dump until explicit operator review."
