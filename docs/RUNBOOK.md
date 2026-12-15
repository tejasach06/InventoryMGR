# Runbook

Operating InventoryMGR in a deployed environment.

## Startup

- Compose uses `just up`. This generates `.env` if missing and runs `podman compose up -d --build`. Inspect services with `just ps` and `just logs`.
- Quadlet setup is in `docs/PODMAN_QUADLET.md`.
- Check readiness with `curl -f http://127.0.0.1:8000/api/health` and `curl -f http://127.0.0.1:3000/`.
- Production images run both application processes as unprivileged UID 1000.

## Configuration

Runtime configuration comes from environment variables. See `.env.example`.

| Variable | Purpose |
|---|---|
| `APP_ENV` | `development` or `production` (Compose defaults to `production`; `just env` writes `development` for local HTTP). Use `production` only over HTTPS because session cookies require a secure connection. |
| `DATABASE_URL` | PostgreSQL connection string (uses the non-superuser `inventorymgr_app` role in Compose and Quadlet). |
| `JWT_SECRET` | Random session signing secret (required in Compose; `just env` generates it). Rotation invalidates sessions. It also keys legacy Fernet LDAP bind passwords that have not been re-saved yet (see `ENCRYPTION_KEY`). |
| `ENCRYPTION_KEY` | 32 random bytes, base64 (`openssl rand -base64 32`); `just env` generates it, Quadlet reads it from the `inventorymgr-encryption-key` Podman secret. Encrypts stored secrets (the LDAP bind password) with AES-256-GCM, independent of `JWT_SECRET`. Required everywhere except `APP_ENV=development` (warns and derives a key from `JWT_SECRET`) and `APP_ENV=test`; a missing or malformed key stops production startup. Back it up: losing it makes the stored LDAP bind password unreadable. Do not rotate it casually: re-enter the LDAP bind password after changing it. Upgrading an existing install: add `ENCRYPTION_KEY=<openssl rand -base64 32>` to `.env` (Compose) or run `just quadlet-secrets` (Quadlet) before deploying; the stored LDAP bind password keeps working and is rewritten in the new format the next time LDAP settings are saved. |
| `POSTGRES_PASSWORD` | Bootstrap PostgreSQL password (required in Compose; `just env` generates it). |
| `BIND_ADDR` | Host bind address for Compose published ports (default `127.0.0.1`; set `0.0.0.0` only deliberately). |
| `IMAGE_TAG` | Image tag for Compose (default `0.1.0`). Pin by `@sha256:...` digest for immutable registry deployments. |
| `SESSION_COOKIE_NAME` and `CSRF_COOKIE_NAME` | Cookie names. Compose forwards the CSRF name to both services. For native or Quadlet deployment, set the same `CSRF_COOKIE_NAME` in backend and frontend runtime environments. The frontend renders it into page metadata at request time; rebuilding is unnecessary. |
| `APP_CORS_ORIGINS` | Comma-separated allowed origins. |
| `BACKUP_DIR` | Backup directory, mounted as `/var/lib/inventorymgr/backups` in the backend container. Keep `./backups` mode `0700` because archives contain full database contents. |
| `INVENTORYMGR_API_URL` | Backend URL used by the frontend at build time. |

## Authentication

Local credentials never fall back to LDAP. LDAP identities cannot claim an existing local account, even through an email alias. Login throttles canonical directory lookup identities, retains at most 4,096 active identity keys, and caps global ingress at 300 attempts per minute.

Email fields accept at most 254 bytes; passwords accept at most 1,024 characters. New and reset passwords require at least eight characters.

Access and refresh tokens are bound to each user's stored credential verifier. A password reset invalidates both token types for that user without signing out other users. Upgrading from tokens without this binding requires a one-time fresh login. Restore still invalidates all prior sessions.

## Backups

Scheduled backups run in the Rust backend and are disabled when `APP_ENV=test`.
The admin-only `/api/backups/*` endpoints support creation, listing, downloading, deletion, and restore.

Archives use the `pg_dump -Fc` custom format.
New filenames are `inventorymgr-YYYYMMDDTHHMMSSZ-<label>-<32 lowercase hex UUID>.dump`.
The unique suffix prevents concurrent manual requests from sharing a destination.
Legacy filenames without the UUID suffix remain readable.
Labels contain lowercase letters or underscores. All file operations validate the complete filename before resolving its path.

Restore requires the database role to have `CREATEDB` and enough disk headroom for a staging database plus a prepared archive. Compose and the supplied PostgreSQL container initialize the application role with this privilege; for an externally managed role, grant it explicitly before using API restore. Restore loads the archive into an isolated `im_restore_<live-DB-OID>_<32 lowercase hex UUID>` database, validates its application revision, applies supported migrations, and prepares a new archive before touching live rows or creating the recovery backup. Unknown revisions return HTTP 400 without invalidating live tokens or changing data.
The destructive restore runs in one transaction with `--exit-on-error`.
A failed command returns an error and cannot produce a successful backup job.
The recovery archive retains the state immediately before restore.

Uploads stream outside the database gate. The administrator and CSRF token are checked before upload and revalidated immediately before exclusive cutover. Ordinary bodies are capped at 2 MiB, CSV multipart uploads at 6 MiB, and restore archives at 2 GiB.

Only one backend instance may own a database at a time. A dedicated advisory connection rejects overlapping processes and remains held through graceful drain. Its connection is probed every five seconds with a two-second timeout; failure stops the server without reconnecting. Detection can take approximately seven seconds plus scheduling delay. This is not instantaneous distributed fencing or an HA deployment contract.

Dumps remain hidden as `.dump.partial` until completed. On startup, interrupted jobs become failed and their partial files are removed. Final archives are not deleted merely because a restored historical job says `running`.

After obtaining ownership, startup reclaims abandoned staging databases only when their exact generated name matches the current live database's OID and their owner is the current PostgreSQL role. Other scopes, owners, malformed names, and old unscoped names are left untouched.

SIGINT and SIGTERM initiate graceful shutdown; allow at least 30 seconds before forced termination.

Session and refresh tokens carry a persisted session-generation identifier.
Restore rotates this identifier before and after the database operation, so earlier tokens cannot remain valid within the same second.
Session invalidation does not depend on recording the job or retaining the requesting administrator in the restored database.
If invalidation cannot be persisted, `BACKUP_DIR/.restore-auth-blocked` keeps authentication blocked across process restarts. Repair the schema, rotate the persisted session generation and epoch cutoff, remove this marker, and restart only after confirming that the repair succeeded. Removing the marker alone does not repair invalidation.

Take a fresh backup before manually restoring live data.
For recovery outside the API, use `pg_restore --single-transaction --exit-on-error --clean --if-exists -d <database> <archive>` and invalidate sessions before reopening access. Note that when restoring raw pre-0027 dumps onto an existing 0027 database, `--clean` will not drop tables introduced in later revisions (such as `vm_deletion_receipts`); migration `0026 -> 0027` safely drops and recreates `vm_deletion_receipts` to purge leftover un-versioned receipts. For fully isolated recovery, restore into a fresh database or execute `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` prior to running `pg_restore`.

### VM deletion and audit preservation

When a VM is deleted via `DELETE /api/vms/{id}` or `POST /api/vms/bulk-delete`, the transaction records an atomic receipt in `vm_deletion_receipts` (`operation_id`, `actor_id`, `vm_ids`, `deleted_at`).
Starting with schema revision `0027`, the foreign key constraint `audit_log_vm_id_fkey` (`ON DELETE CASCADE`) is dropped so that historical audit events in `audit_log` are preserved in the database when VMs are deleted.

- **Audit access boundary**: Direct access via `GET /api/vms/{id}/audit` is gated on the VM record existing in `vms`. Querying audit history for a deleted VM returns `404 Not Found`. Remaining historical access for deleted records is operator-side via direct SQL queries.
- **Restore boundary**: Restoring a database snapshot brings both `audit_log` and `vm_deletion_receipts` back to that snapshot's state. Events and deletion receipts written after the snapshot are replaced and survive only in the automatic `pre_restore` backup archive. Older snapshots upgrade cleanly to revision `0027`, though audit rows for VMs deleted prior to `0027` were already cascaded at deletion time.
- **Replay and timeout semantics**: Bulk deletion supports client-provided `request_id` idempotency keys bound to the selection/restore epoch (`version`). Retrying a lost response with the same `request_id` within the same epoch succeeds idempotently (`204 No Content`) for the same actor and VM targets without re-executing deletion or generating duplicate receipts. Retrying a request from before a database restore returns `409 Conflict` (stale selection) to prevent deleting restored VMs. Mismatched replayed requests return `422 Unprocessable Entity`. Row locks are ordered by UUID with a 5-second lock timeout; lock timeouts (`55P03`), deadlocks (`40P01`), and serialization conflicts (`40001`) abort cleanly returning `503 Service Unavailable`.

## Database migrations

The native migrator in `backend-rust/src/db/mod.rs` executes the embedded revision chain in `backend-rust/migrations/0001_inventory_schema.sql` through SQLx.
Startup uses a PostgreSQL advisory lock. Empty databases receive the full chain.
Recognized historical Alembic revisions receive the remaining upgrades through head `0028`.
Schema revision `0027` drops `audit_log_vm_id_fkey` to preserve audit records on VM deletion, and adds the `vm_deletion_receipts` table for idempotent retry tracking.

`alembic_version.version_num` remains the revision ledger.
There is no `_sqlx_migrations` ledger.
Unknown revisions and nonempty unversioned schemas fail startup.
PostgreSQL 16-to-17 upgrades use `tools/migrate-postgres-16-to-17.sh --confirm` during an explicit maintenance window. The script stops and masks application writers before copying the stopped PostgreSQL 16 volume, validates the PostgreSQL 17 candidate in isolation, and compares database and table row counts before promotion. It retains both the immutable PostgreSQL 16 snapshot and the PostgreSQL 17 volume. Before promotion, rollback restores the PostgreSQL 16 Quadlet configuration; after promotion, rollback requires stopping writers and deliberately selecting the retained PostgreSQL 16 snapshot. Review the script's private evidence directory before deleting either volume. Run `just build-prod` first; the script uses `localhost/inventorymgr-postgres:latest`. Its `inventorymgr-db.container.d/99-pg17-migration.conf` drop-in pins `Image=` to an image ID and overrides the base unit, so hosts migrated earlier keep the previous PostgreSQL image until that line is changed to `localhost/inventorymgr-postgres:latest` in a maintenance window.

## CSV import

The CSV importer is the sole bulk VM importer.
The disks column uses `name:size[:storage_name[:storage_type]]`.
Proxmox updates require both `external_id` or `vmid` and `name` to match an existing VM.
The `virtual_hosts` column accepts a JSON array of strings or a `;`-separated list. The legacy `fqdn` header is an alias when `virtual_hosts` is empty.
Each trimmed host is at most 255 characters, and a row may list at most 100 hosts. Oversized rows are rejected, never truncated.
Duplicates are removed case-insensitively. A supplied list replaces the stored list on update.

Import is preview-then-commit.
`/api/imports` reports `create`, `update`, `unchanged`, `decommission`, `conflict`, or `invalid` for each row before writing data.


CSV exports prefix spreadsheet formula trigger characters with an apostrophe. XLSX exports use explicit string cells rather than formula cells.

## Alerts

See `docs/ALERTS.md`.
Both `template` and `backup` tags exclude VMs from alert predicates, regardless of case.

## Troubleshooting

| Symptom | Check |
|---|---|
| Backend container unhealthy | Read `podman compose logs backend` and confirm database readiness. |
| Frontend returns 502 | Confirm backend health and the `INVENTORYMGR_API_URL` network address. |
| LDAP login fails | Inspect the admin-only LDAP settings and confirm that the bind credential decrypts: values saved by this release need the same `ENCRYPTION_KEY`; an older unprefixed value needs the original `JWT_SECRET` until the LDAP settings are saved once. |
| Settings endpoint returns 403 | These endpoints require an administrator. |
| Migration drift | Compare `alembic_version` with head `0028`. Test repair on an isolated copy before touching live data. |
| Backup filename rejected | Keep the generated archive name. Only the documented timestamp, label, optional UUID suffix, and `.dump` extension are allowed. |
| Access blocked after restore failure | Check restore and invalidation errors before restarting. Confirm database integrity and session-generation persistence before reopening access. |

## Deployment

`./deploy.sh` deploys `main` through rootless Podman Compose.
Backend and frontend build from service-local contexts.
Healthchecks target `127.0.0.1`.
Compose segments traffic across `frontend_net` (frontend + backend) and internal `backend_net` (backend + db), and does not publish PostgreSQL to the host by default. For host access to PostgreSQL, add a `docker-compose.override.yml` publishing `127.0.0.1:${POSTGRES_PORT:-5432}:5432`.
Run `just verify` and `just audit` before deploying.

### Migrating an existing database to the non-superuser role

Fresh volumes automatically create `inventorymgr_app` (`NOSUPERUSER CREATEDB NOCREATEROLE`) as the database owner via `postgres/init/01-create-app-role.sh`. Existing volumes continue working with `DATABASE_URL` pointing at `inventorymgr`, or can be migrated idempotently as the superuser:

`REASSIGN OWNED BY inventorymgr` does **not** work here: `inventorymgr` is the bootstrap superuser and Postgres refuses with "cannot reassign ownership of objects owned by role inventorymgr because they are required by the database system". Change ownership object by object instead. Run as the bootstrap superuser, inside one transaction, replacing `<APP_DB_PASSWORD>`:

```sql
BEGIN;
DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'inventorymgr_app') THEN
    CREATE ROLE inventorymgr_app WITH LOGIN PASSWORD '<APP_DB_PASSWORD>' NOSUPERUSER CREATEDB NOCREATEROLE;
  END IF;
END $mig$;
ALTER DATABASE inventorymgr OWNER TO inventorymgr_app;
ALTER SCHEMA public OWNER TO inventorymgr_app;
DO $mig$
DECLARE r record;
BEGIN
  -- tables, views, sequences (identity/serial-owned sequences follow their table)
  FOR r IN
    SELECT format('ALTER %s %I.%I OWNER TO inventorymgr_app',
             CASE c.relkind WHEN 'r' THEN 'TABLE' WHEN 'p' THEN 'TABLE' WHEN 'v' THEN 'VIEW'
                            WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' END,
             n.nspname, c.relname) AS ddl
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S','f')
      AND pg_get_userbyid(c.relowner) = 'inventorymgr'
      AND NOT (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a','i')))
  LOOP EXECUTE r.ddl; END LOOP;
  -- functions that are not part of an extension
  FOR r IN
    SELECT format('ALTER FUNCTION %s OWNER TO inventorymgr_app', p.oid::regprocedure) AS ddl
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND pg_get_userbyid(p.proowner) = 'inventorymgr'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP EXECUTE r.ddl; END LOOP;
  -- enum and domain types
  FOR r IN
    SELECT format('ALTER TYPE %I.%I OWNER TO inventorymgr_app', n.nspname, t.typname) AS ddl
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typtype IN ('e','d') AND pg_get_userbyid(t.typowner) = 'inventorymgr'
  LOOP EXECUTE r.ddl; END LOOP;
END $mig$;
COMMIT;
```

Then set `POSTGRES_PASSWORD` (bootstrap superuser) and `APP_DB_PASSWORD` (the app role, defaults to `POSTGRES_PASSWORD` when unset) in `.env`, and rotate the superuser password with `ALTER ROLE inventorymgr PASSWORD '...'`. Verified on a database with 91 VM rows: afterwards the app role is `NOSUPERUSER`, owns the database and every table in `public`, and no data changes.

The production backend is Rust-only.
The Rust regression harness lives in `tools/parity/`; `just setup` builds it.

`just verify` builds Rust, runs backend and frontend checks, compares HTTP contracts, checks empty and historical database upgrades, exercises restore concurrency, and runs Playwright.
Evidence defaults to a fresh `.audit/verification-<UTC timestamp>` directory. Set `VERIFY_OUTPUT_DIR` to choose another new directory; existing output paths are rejected. `SUCCESS` is written only after every gate passes.
The three migration startup scenarios include a separate historical-row preservation assertion.
HTTP operation coverage includes unauthenticated boundary probes and does not by itself prove every successful workflow.

`just e2e` uses `tools/run-rust-e2e.sh`.
It creates disposable PostgreSQL and application processes on allocated ports and removes only its own resources.
It never falls back to the application's `DATABASE_URL`.
`just build-prod` defaults the frontend backend URL to `http://inventorymgr-backend:8000` for Quadlet networking.

## Deployment verification

Run from the VM101 checkout:

```bash
just test-deploy-compose
just test-deploy-quadlet
just test-deploy
```

The combined command builds one backend image and two frontend images, then
verifies Compose and Quadlet sequentially on Aspire (`tejas@192.168.0.21`). The
frontend builds use their actual mode-specific backend DNS addresses. Runtime
testing uses transferred images, not source builds on Aspire or `deploy.sh`.

VM101 needs rootless Podman, Bash, Git, Node.js (with `pnpm install` run in `frontend/`),
OpenSSL, jq, SSH/SCP, GNU timeout, flock, tar, and checksum utilities. Aspire needs
rootless Podman, a working Compose provider, OpenSSL, jq, curl, ss, an accessible
user systemd bus, journalctl, flock, tar, and checksum utilities. Configure
batch-mode SSH and verified host keys from VM101 to Aspire before running.
The verifier does not enable lingering, invoke sudo, or change the firewall.
Aspire must have at least 10 GiB free in its home filesystem.

An exclusive VM101 repository lock and Aspire user lock reject concurrent runs.
Existing InventoryMGR containers (including stopped ones), units and definitions,
network, database volume, secrets, fixed image tags, backup directory, or listeners
on 3000/8000 cause refusal. The verifier never stops those resources or prunes
host-wide state. Compose uses a unique project, fresh database, fresh credentials,
private backups, and loopback-only allocated ports. Quadlet uses the unchanged
production names after checking that they are absent.

Evidence is private under `.audit/deployment-<run-id>/`: source revision and dirty
state, source checksums, build logs, image identities, Aspire logs, phase results,
and cleanup results. `SUCCESS` appears only after deployment checks, evidence
retrieval, and cleanup all succeed. Build limits are 30 minutes per image,
transfer/load limits are 10 minutes, startup limits are 15 minutes per phase,
and HTTP requests have five-second limits. Diagnostic commands have 15-second
limits and retain at most 100 lines / 5 MiB per stream. Build logs are retained
separately. Secrets are generated per run and redacted from diagnostic output.

Checks include PostgreSQL revision `0028`, PostgreSQL 17 clients, application UID
1000, actual running image IDs, direct health, frontend availability, API routing
through the frontend, and 60 seconds of healthy service state without unexpected
restarts. Compose also restarts against the same database volume. Quadlet starts
database, backend, and frontend through explicit readiness gates: this does not
prove that `After=`/`Requires=` alone provides unattended cold-boot readiness.

Failure evidence is captured before cleanup. Quadlet services are stopped before
their source files, containers, network, volume, secrets, and backup directory
are removed. Exact resource identities and staged file hashes protect cleanup.
The original error and cleanup errors are reported separately.

An interrupted host or forced worker termination can leave an ownership manifest
under `~/.local/state/inventorymgr-deployment-verification/<run-id>/` on Aspire.
The next run checks worker liveness and refuses stale state rather than deleting
by name. Inspect the manifest, worker identity, exact resource IDs, and staged
file checksums before recovery. Preserve evidence; never use a global prune or
remove all `inventorymgr*` resources by prefix. Uncertain ownership is a cleanup
failure, not permission to delete.

| Failure | Evidence / action |
|---|---|
| Build failed | Read the corresponding VM101 build log and original command status. |
| Transfer or load failed | Compare archive checksum and image IDs; inspect `image-load.log`. |
| Frontend API fails | Check the mode-specific build-time rewrite and backend container DNS. |
| Backup probe fails | Check rootless UID mapping; do not grant world-write access. |
| Migration fails | Read backend diagnostics and `alembic_version`; do not pre-apply SQL to hide it. |
| Unit not generated | Read `quadlet-generator.log` and user manager diagnostics. |
| Cleanup fails | Inspect `ownership.tsv` and recorded IDs; leave pre-existing resources untouched. |

## Dependency policy

Use the previous stable minor line's latest patch where it remains safe and compatible. Keep an already-newer safe line rather than downgrading solely to satisfy that rule. Security fixes and runtime/API compatibility take precedence.

Runtime pins are Rust 1.98.1 (`backend-rust/rust-toolchain.toml`, `tools/parity/rust-toolchain.toml`), Node.js 24.22.3 (`.node-version`), and pnpm 12.14.0 (`frontend/package.json`). Lockfiles and frozen/locked installation are required.
Container base images, including the PostgreSQL base and gosu builder in `postgres/Dockerfile`, and PostgreSQL test images are pinned by manifest digest. Retain the PostgreSQL deployment distribution when refreshing a digest; switching Alpine and glibc distributions can change collation behavior.

Next.js 16.4.3 is a security exception: the preceding minor is affected by critical advisories fixed in 16.4.1. Rust uses jsonwebtoken 10.3.0 with the `aws_lc_rs` backend, which avoids `rsa` 0.9 (RUSTSEC-2023-0071), and retains rand_core 0.6.4 to match argon2 0.5's password-hash trait family. These compatibility exceptions passed the dependency advisory scan; this does not establish upstream long-term support.

Application image bases use Debian 13 (Trixie), a security exception to the older distribution baseline after the Debian 12 image scan reported numerous vendor-unfixed findings. Runtime package updates are applied during image builds. The frontend runtime excludes npm, Corepack, and Yarn; its healthcheck uses Node's built-in HTTP client rather than adding curl. The PostgreSQL deployment remains on its pinned Alpine image; this changes application/client images, not the database volume's distribution.

Reaudit after any non-frozen dependency resolution. Do not downgrade a patched package merely to reach N−1.
