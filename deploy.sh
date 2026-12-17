#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

branch="$(git rev-parse --abbrev-ref HEAD)"
if [ "$branch" != "main" ]; then
    echo "error: deploy.sh must run on main (current branch: $branch)" >&2
    exit 1
fi
git pull --ff-only origin main

just env
if [ "${APP_ENV:-}" != "production" ] && grep -Eq '^[[:space:]]*APP_ENV=development([[:space:]]|#|$)' .env; then
    echo "error: .env sets APP_ENV=development (disables Secure cookies); set APP_ENV=production in .env or pass APP_ENV=production" >&2
    exit 1
fi
export APP_ENV="${APP_ENV:-production}"
# Runs the release images pinned by digest in docker-compose.yml; bump the digests to deploy a new release.
podman compose pull
podman compose up -d --no-build
podman compose ps
