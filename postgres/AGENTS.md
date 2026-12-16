# PostgreSQL image agent instructions

The root `AGENTS.md` contains project-wide rules. This guide covers the custom
database image in this directory.

`Dockerfile` builds `gosu` from a pinned upstream commit with the pinned Go
image, then copies the binary into the digest-pinned PostgreSQL 18 Alpine
image. Keep PostgreSQL 18 and the Alpine distribution unless the data migration
plan explicitly changes. `PGDATA` stays pinned to `/var/lib/postgresql/data`
so existing volume mounts keep working; the stock 18 default would store data
outside the mounted volume. A major bump needs a new `tools/migrate-postgres-*`
script and runbook section first (`../tools/migrate-postgres-17-to-18.sh` is
the current one).

When changing the image, check every consumer: `../docker-compose.yml`,
`../docker-compose.e2e-db.yml`, `../quadlet/inventorymgr-db.container`,
`../.github/workflows/images.yml`, and the PostgreSQL migration and deployment
verification scripts in `../tools/`. Preserve existing database volumes;
image changes do not authorize volume deletion or replacement.

The `.dockerignore` intentionally sends only `Dockerfile` to the build
context. Keep the image build self-contained.
