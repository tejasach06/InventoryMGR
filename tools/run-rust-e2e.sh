#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
for tool in podman openssl node curl; do
  command -v "$tool" >/dev/null 2>&1 || { echo "Missing required tool: $tool" >&2; exit 1; }
done
work="$(mktemp -d)"
mkdir -p "$work/pg-bin"
(cd tools/parity && env -u CARGO_TARGET_DIR cargo build --locked --bin pg-bridge)
for tool in pg_dump pg_restore; do
  install -m 700 tools/parity/target/debug/pg-bridge "$work/pg-bin/$tool"
done
container="inventorymgr-e2e-$(basename "$work" | tr '[:upper:]' '[:lower:]')"
backend_pid=""
frontend_pid=""
cleanup() {
  status=$?
  for pid in "$frontend_pid" "$backend_pid"; do
    if [ -n "$pid" ]; then
      kill -TERM -- "-$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  podman rm -f "$container" >/dev/null 2>&1 || true
  if [ "$status" -ne 0 ]; then
    log_dir="frontend/reports/e2e-$(basename "$work")"
    mkdir -p "$log_dir"
    cp "$work/backend.log" "$work/frontend.log" "$log_dir/" 2>/dev/null || true
    echo "E2E application logs: $log_dir" >&2
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

bash tools/gen-db-certs.sh "$work/certs" >/dev/null
# Same TLS-only server settings as the bundled database; the entrypoint copies the key into a postgres-owned file.
podman run --detach --name "$container" --publish 127.0.0.1::5432 --env POSTGRES_HOST_AUTH_METHOD=trust --env POSTGRES_DB=inventorymgr_e2e \
  --env PG_HBA_FILE=/etc/postgresql/pg_hba.test.conf \
  --volume "$work/certs/server.crt:/run/secrets/db_server_crt:ro,z" --volume "$work/certs/server.key:/run/secrets/db_server_key:ro,z" \
  --volume "$REPO_ROOT/postgres/pg-tls-entrypoint.sh:/usr/local/bin/pg-tls-entrypoint.sh:ro,z" \
  --volume "$REPO_ROOT/postgres/pg_hba.test.conf:/etc/postgresql/pg_hba.test.conf:ro,z" \
  --entrypoint pg-tls-entrypoint.sh docker.io/library/postgres:18-trixie@sha256:32f5fdbf4d27ebe0d4552313126a593400f40b21bff207e43617b2305838bce3 postgres >/dev/null
for attempt in {1..60}; do
  if podman exec "$container" pg_isready -h 127.0.0.1 -U postgres -d inventorymgr_e2e >/dev/null 2>&1; then break; fi
  if [ "$attempt" -eq 60 ]; then echo "Postgres readiness timed out" >&2; exit 1; fi
  sleep 1
done
db_port="$(podman port "$container" 5432/tcp)"
db_port="${db_port##*:}"
export TEST_DATABASE_URL="postgresql://postgres@127.0.0.1:$db_port/inventorymgr_e2e?sslmode=verify-full&sslrootcert=$work/certs/ca.crt"
export PG_BIN_DIR="$work/pg-bin" PARITY_PG_CONTAINER="$container"
export PARITY_PG_URL="postgresql://postgres@127.0.0.1:5432/inventorymgr_e2e"
export DATABASE_URL="$TEST_DATABASE_URL" APP_ENV=test HOST=127.0.0.1
JWT_SECRET="$(openssl rand -hex 32)"
export JWT_SECRET
export BACKUP_DIR="$work/backups"
read -r backend_port frontend_port < <(node -e 'const n=require("net");const mk=c=>{const s=n.createServer();s.listen(0,"127.0.0.1",()=>c(s));};mk(a=>mk(b=>{console.log(a.address().port,b.address().port);a.close();b.close();}));')
export INVENTORYMGR_API_URL="http://127.0.0.1:$backend_port"
export BASE_URL="http://127.0.0.1:$frontend_port"
export INVENTORYMGR_E2E_RUNNER=1
export CARGO_TARGET_DIR="$REPO_ROOT/backend-rust/target"
(cd backend-rust && cargo build --locked)
(cd frontend && pnpm run build)
mkdir -p frontend/.next/standalone/.next
cp -r frontend/.next/static frontend/.next/standalone/.next/
if [ -d frontend/public ]; then cp -r frontend/public frontend/.next/standalone/; fi
mkdir -p frontend/reports
# Set after the build to exercise runtime cookie configuration.
export CSRF_COOKIE_NAME=inventorymgr_e2e+csrf

setsid env PORT="$backend_port" "$CARGO_TARGET_DIR/debug/inventorymgr-backend" >"$work/backend.log" 2>&1 &
backend_pid=$!
setsid env PORT="$frontend_port" HOSTNAME=127.0.0.1 node frontend/.next/standalone/server.js >"$work/frontend.log" 2>&1 &
frontend_pid=$!
for attempt in {1..90}; do
  if ! kill -0 "$backend_pid" "$frontend_pid" 2>/dev/null; then
    cat "$work/backend.log" "$work/frontend.log" >&2
    exit 1
  fi
  if curl -fsS "$INVENTORYMGR_API_URL/api/health" >/dev/null 2>&1 && curl -fsS "$BASE_URL/login" >/dev/null 2>&1; then break; fi
  if [ "$attempt" -eq 90 ]; then cat "$work/backend.log" "$work/frontend.log" >&2; exit 1; fi
  sleep 1
done
(cd frontend && node node_modules/@playwright/test/cli.js test "$@")
