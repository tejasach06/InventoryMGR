# Podman Quadlet Deployment

Alternative to `docker-compose.yml` for running InventoryMGR as native
systemd-managed Podman containers (rootless). Unit files live in `quadlet/`.

## Units

| File | Purpose |
|---|---|
| `inventorymgr.network` | Podman network for frontend and backend. |
| `inventorymgr-db.network` | Internal Podman network for backend and database (`Internal=true`). |
| `inventorymgr-pgdata.volume` | Named volume for Postgres data. |
| `inventorymgr-db.container` | PostgreSQL 18 (official `postgres:18-alpine` with rebuilt `gosu`; see `postgres/Dockerfile`). |
| `inventorymgr-backend.container` | Rust backend; depends on `inventorymgr-db.service`. Has the network alias `backend`, which the release frontend image calls. |
| `inventorymgr-frontend.container` | Next.js frontend; depends on `inventorymgr-backend.service`. |

The database consumes `inventorymgr-postgres-password` and `inventorymgr-app-db-password`
(for creating the non-superuser `inventorymgr_app` role on first boot) and mounts the TLS pair
`inventorymgr-db-server-crt` / `inventorymgr-db-server-key` (it refuses to start
without them). The backend mounts the CA `inventorymgr-db-ca` and consumes
`inventorymgr-jwt-secret`, `inventorymgr-encryption-key` (the AES-256-GCM key for
stored secrets) and `inventorymgr-database-url` (which connects as `inventorymgr_app`
with `inventorymgr-app-db-password` and must set
`sslmode=verify-full&sslrootcert=/run/secrets/db_ca`) as environment secrets.
The frontend has no `Secret=` directives.

## First-time setup

```
just quadlet-secrets    # creates inventorymgr-jwt-secret, -encryption-key, -postgres-password,
                         # -app-db-password, -db-ca, -db-server-crt, -db-server-key (certs/ from
                         # tools/gen-db-certs.sh),
                         # -database-url Podman secrets (idempotent)
```

The units run the release images from GHCR, pinned by `@sha256:` digest (currently
`v0.2.0`); systemd pulls them on first start. To upgrade, bump the three `Image=` digests.
To run images built from source instead, run `just build-prod` and point each unit at its
`localhost/inventorymgr-*:latest` tag with a drop-in (for example
`~/.config/containers/systemd/inventorymgr-backend.container.d/local.conf` containing
`[Container]` and `Image=localhost/inventorymgr-backend:latest`).

Then copy `quadlet/*.container`, `*.network`, `*.volume` into
`~/.config/containers/systemd/` (rootless) and:

```
systemctl --user daemon-reload
systemctl --user start inventorymgr-db.service
systemctl --user start inventorymgr-backend.service
systemctl --user start inventorymgr-frontend.service
```

Quadlet generates the corresponding `.service` units from the unit files
automatically on `daemon-reload`.

## Health & ports

- Backend health: `HealthCmd=curl -f http://127.0.0.1:8000/api/health`,
  published at `127.0.0.1:8000` only (bind to loopback; front a reverse proxy
  for external access).
- `inventorymgr-db` and `inventorymgr-backend` set `Notify=healthy`, so systemd
  waits for each unit's healthcheck to pass before starting dependent units via
  `Requires=` and `After=`.
- The backup mount uses `%h/inventorymgr-backups` (keep mode `0700` because backup archives contain full database contents). `inventorymgr-backend.container` sets `UserNS=keep-id:uid=1000,gid=1000` so container UID/GID 1000 maps to your host user; keep `%h/inventorymgr-backups` owned by your host user (do not make it world-writable).

## Rotating secrets

Podman secrets are immutable once created. To rotate:

```
podman secret rm inventorymgr-jwt-secret   # or inventorymgr-encryption-key (re-enter the LDAP bind password afterwards)
just quadlet-secrets
systemctl --user restart inventorymgr-backend.service
```

App database secrets (`inventorymgr-app-db-password` /
`inventorymgr-database-url`) must be rotated together. `just quadlet-secrets`
refuses to create one without the other (see `justfile`), and leaves
`inventorymgr-postgres-password` untouched.

To separate `inventorymgr_app` from `inventorymgr-postgres-password` on an
existing install (or to rotate `inventorymgr-app-db-password` without putting
the password on a command line):

1. Create the new `inventorymgr-app-db-password` secret (if rotating an existing
   one, run `podman secret rm inventorymgr-app-db-password` first):
   ```sh
   openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n' | podman secret create inventorymgr-app-db-password -
   ```
2. Update the `inventorymgr_app` role inside the database container over the
   local socket, reading the password from the secret via stdin:
   ```sh
   {
     printf "\\set app_password '"
     podman secret inspect --showsecret --format '{{.SecretData}}' inventorymgr-app-db-password | tr -d '\n' | sed "s/'/''/g"
     printf "'\n"
     printf "SELECT format('ALTER ROLE %%I PASSWORD %%L', 'inventorymgr_app', :'app_password')\\gexec\n"
   } | podman exec -i inventorymgr-db psql -U inventorymgr -d inventorymgr -v ON_ERROR_STOP=1
   ```
3. Recreate `inventorymgr-database-url` from the secret:
   ```sh
   podman secret rm inventorymgr-database-url
   {
     printf 'postgresql://inventorymgr_app:'
     podman secret inspect --showsecret --format '{{.SecretData}}' inventorymgr-app-db-password | tr -d '\n'
     printf '@inventorymgr-db:5432/inventorymgr?sslmode=verify-full&sslrootcert=/run/secrets/db_ca'
   } | podman secret create inventorymgr-database-url -
   ```
4. Copy the updated `quadlet/inventorymgr-db.container` to
   `~/.config/containers/systemd/`, run `systemctl --user daemon-reload`, and
   restart the backend (`systemctl --user restart inventorymgr-backend.service`).

## Compose vs. Quadlet

Use `docker-compose.yml` (`just up`/`just down`) for local and development.
The E2E gate uses the isolated Rust browser runner, which manages its own
PostgreSQL container.
Use Quadlet for a systemd-managed host deployment with secrets and
`Requires=`/`After=` unit ordering instead of Compose's `depends_on`.

## Deployment verification

`just test-deploy quadlet` verifies the checked-in units on this machine's
rootless Podman under the user's systemd (Linux only; needs a login session or
lingering). It needs ports 3000 and 8000 free and no existing `inventorymgr*`
containers, secrets, units or volumes. `just test-deploy all` runs Compose, then
Quadlet. See [the runbook](./RUNBOOK.md#deployment-verification).
