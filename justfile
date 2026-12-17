set dotenv-load := true
home := env("HOME", home_directory())
path_sep := if os() == "windows" { ";" } else { ":" }
export PATH := home + "/.cargo/bin" + path_sep + home + "/.local/bin" + path_sep + env("PATH")
exe := if os() == "windows" { ".exe" } else { "" }

setup:
	#!/usr/bin/env bash
	set -euo pipefail
	for tool in rustc cargo cc openssl node pnpm podman; do
	    command -v "$tool" >/dev/null || { echo "Install $tool before running just setup (see README.md)" >&2; exit 1; }
	done
	(cd frontend && pnpm install --frozen-lockfile --strict-peer-dependencies)
	(cd frontend && pnpm exec playwright install chromium --no-shell)
	(cd tools/parity && env -u CARGO_TARGET_DIR cargo build --locked)
	(cd backend-rust && cargo build --locked)

db-up:
	#!/usr/bin/env bash
	set -euo pipefail
	podman compose -f docker-compose.e2e-db.yml up -d
	for attempt in {1..60}; do
	    if podman compose -f docker-compose.e2e-db.yml exec -T db-test pg_isready -U inventorymgr -d inventorymgr_test >/dev/null 2>&1; then break; fi
	    if [ "$attempt" -eq 60 ]; then echo "Development PostgreSQL readiness timed out" >&2; exit 1; fi
	    sleep 1
	done
	if ! podman compose -f docker-compose.e2e-db.yml exec -T db-test psql -U inventorymgr -d postgres -tc "SELECT 1 FROM pg_database WHERE datname = 'inventorymgr'" | grep -q 1; then
	    podman compose -f docker-compose.e2e-db.yml exec -T db-test createdb -U inventorymgr inventorymgr
	fi

env:
	#!/usr/bin/env bash
	set -euo pipefail
	mkdir -p backups
	chmod 700 backups
	bash tools/gen-db-certs.sh certs
	if [ -f .env ]; then
	    echo ".env exists, leaving it alone"
	else
	    umask 077
	    jwt_secret="$(openssl rand -hex 32)"
	    encryption_key="$(openssl rand -base64 32)"
	    postgres_password="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
	    app_db_password="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
	    certs_dir="$(pwd)/certs"
	    sed \
	        -e "s|^JWT_SECRET=.*|JWT_SECRET=${jwt_secret}|" \
	        -e "s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=${encryption_key}|" \
	        -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=${postgres_password}|" \
	        -e "s|^APP_DB_PASSWORD=.*|APP_DB_PASSWORD=${app_db_password}|" \
	        -e "s|CERTS_DIR|${certs_dir// /%20}|g" \
	        .env.example > .env
	    echo "wrote .env with generated JWT_SECRET, ENCRYPTION_KEY, POSTGRES_PASSWORD, and APP_DB_PASSWORD"
	fi

build-prod:
	#!/usr/bin/env bash
	set -euo pipefail
	podman build -t localhost/inventorymgr-postgres:latest ./postgres
	podman build -t localhost/inventorymgr-backend:latest ./backend-rust
	podman build -t localhost/inventorymgr-frontend:latest --build-arg "INVENTORYMGR_API_URL=${INVENTORYMGR_API_URL:-http://inventorymgr-backend:8000}" ./frontend

quadlet-secrets:
	#!/usr/bin/env bash
	set -euo pipefail
	secret_exists() { podman secret exists "$1" >/dev/null 2>&1; }
	if secret_exists inventorymgr-jwt-secret; then
		echo "inventorymgr-jwt-secret exists — leaving it alone"
	else
		openssl rand -hex 32 | podman secret create inventorymgr-jwt-secret - >/dev/null
		echo "created inventorymgr-jwt-secret"
	fi
	if secret_exists inventorymgr-encryption-key; then
		echo "inventorymgr-encryption-key exists — leaving it alone"
	else
		openssl rand -base64 32 | tr -d '\n' | podman secret create inventorymgr-encryption-key - >/dev/null
		echo "created inventorymgr-encryption-key"
	fi
	bash tools/gen-db-certs.sh certs
	for pair in inventorymgr-db-ca:ca.crt inventorymgr-db-server-crt:server.crt inventorymgr-db-server-key:server.key; do
		name="${pair%%:*}"
		if secret_exists "$name"; then
			echo "$name exists — leaving it alone"
		else
			podman secret create "$name" "certs/${pair#*:}" >/dev/null
			echo "created $name"
		fi
	done
	if secret_exists inventorymgr-postgres-password; then
		echo "inventorymgr-postgres-password exists — leaving it alone"
	else
		postgres_password="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
		printf '%s' "$postgres_password" | podman secret create inventorymgr-postgres-password - >/dev/null
		echo "created inventorymgr-postgres-password"
	fi
	app_exists=0
	dburl_exists=0
	secret_exists inventorymgr-app-db-password && app_exists=1 || true
	secret_exists inventorymgr-database-url && dburl_exists=1 || true
	if [ "$app_exists" -eq 1 ] && [ "$dburl_exists" -eq 1 ]; then
		echo "app database secrets exist — leaving them alone"
	elif [ "$app_exists" -eq 0 ] && [ "$dburl_exists" -eq 0 ]; then
		app_db_password="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
		printf '%s' "$app_db_password" | podman secret create inventorymgr-app-db-password - >/dev/null
		printf 'postgresql://inventorymgr_app:%s@inventorymgr-db:5432/inventorymgr?sslmode=verify-full&sslrootcert=/run/secrets/db_ca' "$app_db_password" | podman secret create inventorymgr-database-url - >/dev/null
		echo "created inventorymgr-app-db-password and inventorymgr-database-url"
	elif [ "$app_exists" -eq 0 ] && [ "$dburl_exists" -eq 1 ]; then
		echo "error: inventorymgr-database-url exists without inventorymgr-app-db-password (existing install)" >&2
		echo "follow the app DB password rotation steps in docs/PODMAN_QUADLET.md instead of removing secrets and rerunning" >&2
		exit 1
	else
		echo "error: inventorymgr-app-db-password exists without inventorymgr-database-url" >&2
		echo "follow the app DB password rotation steps in docs/PODMAN_QUADLET.md to recreate inventorymgr-database-url" >&2
		exit 1
	fi

up: env
	mkdir -p backups && chmod 700 backups
	POSTGRES_IMAGE=localhost/inventorymgr-postgres:dev BACKEND_IMAGE=localhost/inventorymgr-backend:dev FRONTEND_IMAGE=localhost/inventorymgr-frontend:dev podman compose up -d --build
	@echo "frontend: http://${BIND_ADDR:-127.0.0.1}:${FRONTEND_PORT:-3000}  api: http://${BIND_ADDR:-127.0.0.1}:${BACKEND_PORT:-8000}/api/health"

down:
	podman compose down

logs:
	podman compose logs -f

ps:
	podman compose ps

native-prereqs:
	#!/usr/bin/env bash
	set -euo pipefail
	for tool in pg_dump pg_restore; do
	    command -v "$tool" >/dev/null || { echo "Install PostgreSQL 18 clients for native backups, or use just up" >&2; exit 1; }
	    "$tool" --version | grep -Eq ' \(PostgreSQL\) 18\.' || { echo "$tool must be PostgreSQL 18" >&2; exit 1; }
	done

up-local: native-prereqs env db-up
	#!/usr/bin/env bash
	set -euo pipefail
	(cd backend-rust && cargo build --locked)
	(cd frontend && pnpm install --frozen-lockfile --strict-peer-dependencies && pnpm run build)
	export BACKUP_DIR="$(realpath -m "${BACKUP_DIR:-backups}")"
	backend_pid=""
	cleanup() { if [ -n "$backend_pid" ]; then kill "$backend_pid" 2>/dev/null || true; wait "$backend_pid" 2>/dev/null || true; fi; }
	trap cleanup EXIT
	trap 'exit 130' INT
	trap 'exit 143' TERM
	(cd backend-rust && exec ./target/debug/inventorymgr-backend) &
	backend_pid=$!
	echo "frontend: http://127.0.0.1:3000  api: http://127.0.0.1:8000/api/health"
	(cd frontend && pnpm run start)

api-dev:
	cd backend-rust && APP_ENV="${APP_ENV:-development}" cargo run --locked

web-dev:
	cd frontend && pnpm run dev

api-test:
	cd backend-rust && cargo test --locked

web-test:
	cd frontend && pnpm run test

e2e:
	bash tools/run-rust-e2e.sh

# mode: compose (default), quadlet (Linux user systemd) or all.
test-deploy mode="compose":
	bash tools/verify-deployment.sh local {{mode}}

verify:
	#!/usr/bin/env bash
	set -euo pipefail
	repo_root="$PWD"
	export CARGO_TARGET_DIR="$repo_root/backend-rust/target"
	# Native Windows processes find WSL bash in System32 before Git Bash; pin the bash running this recipe
	export TEST_BASH="${TEST_BASH:-$(command -v cygpath >/dev/null && cygpath -m "$BASH" || echo "$BASH")}"
	cd backend-rust
	cargo build --locked
	# aws-lc-rs is the only TLS crypto provider; any output here means ring is back in the tree
	if [ -n "$(cargo tree --locked --target all -i ring 2>/dev/null)" ]; then echo "ring is in the dependency tree" >&2; exit 1; fi
	cargo test --locked -- --include-ignored --test-threads=1
	cd ../frontend
	pnpm run lint
	pnpm run test
	cd ..
	rust_binary="$CARGO_TARGET_DIR/debug/inventorymgr-backend{{exe}}"
	(cd tools/parity && env -u CARGO_TARGET_DIR cargo build --locked)
	parity_bin="$repo_root/tools/parity/target/debug/parity{{exe}}"
	evidence="${VERIFY_OUTPUT_DIR:-$repo_root/.audit/verification-$(date -u +%Y%m%dT%H%M%SZ)}"
	test ! -e "$evidence" || { echo "Verification output already exists: $evidence" >&2; exit 1; }
	mkdir -p "$evidence"
	"$parity_bin" http --rust-binary "$rust_binary" --output "$evidence/http" --scratch-dir "$evidence/scratch"
	"$parity_bin" migrations --rust-binary "$rust_binary" --output "$evidence/migrations"
	if [ "{{os()}}" = windows ]; then
	    echo "Windows portable checks passed, but the full gate is incomplete." >&2
	    echo "Skipped Linux-only steps: restore-concurrency, e2e (via tools/run-rust-e2e.sh), test-deploy." >&2
	    echo 'Run the full `just verify` gate on Linux before calling work done.' >&2
	    exit 1
	fi
	"$parity_bin" restore-concurrency --rust-binary "$rust_binary" --output "$evidence/restore-concurrency"
	bash tools/run-rust-e2e.sh
	printf 'verified_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$evidence/SUCCESS"

audit:
	#!/usr/bin/env bash
	set -euo pipefail
	echo "=== Frontend (pnpm audit) ==="
	(cd frontend && pnpm audit)
	echo "=== Backend (cargo audit) ==="
	(cd backend-rust && cargo audit)
	(cd tools/parity && env -u CARGO_TARGET_DIR cargo audit)
	echo "=== TypeScript typecheck ==="
	(cd frontend && pnpm run typecheck)
	echo "=== Accepted risks check ==="
	bash tools/check-accepted-risks.sh
	node tools/compose-self-check.mjs
