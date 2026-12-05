#!/bin/sh
set -eu

APP_DB_USER="${APP_DB_USER:-inventorymgr_app}"
APP_DB_PASSWORD="${APP_DB_PASSWORD:-$POSTGRES_PASSWORD}"

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=app_user="$APP_DB_USER" \
  --set=app_password="$APP_DB_PASSWORD" \
  --set=db_name="$POSTGRES_DB" <<'EOSQL'
SELECT format(
  'CREATE ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER CREATEDB NOCREATEROLE',
  :'app_user',
  :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user')\gexec

SELECT format('ALTER DATABASE %I OWNER TO %I', :'db_name', :'app_user')\gexec
SELECT format('ALTER SCHEMA public OWNER TO %I', :'app_user')\gexec
EOSQL
