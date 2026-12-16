#!/bin/sh
# Wraps the official image entrypoint so the server only starts with TLS 1.3 and the hybrid post-quantum group.
# Secret files are mounted with whatever owner and mode the runtime gives them, but PostgreSQL insists on a key it
# owns with mode 0600, so copy them into a postgres-owned directory first. Missing secrets stop the container.
set -eu
tls=/run/postgresql-tls
install -d -m 0700 -o postgres -g postgres "$tls"
install -m 0600 -o postgres -g postgres /run/secrets/db_server_key "$tls/server.key"
install -m 0644 -o postgres -g postgres /run/secrets/db_server_crt "$tls/server.crt"
if [ "${1:-}" = postgres ]; then
    shift
    set -- postgres \
        -c ssl=on \
        -c ssl_cert_file="$tls/server.crt" \
        -c ssl_key_file="$tls/server.key" \
        -c ssl_min_protocol_version=TLSv1.3 \
        -c ssl_groups=X25519MLKEM768:X25519 \
        -c hba_file="${PG_HBA_FILE:-/etc/postgresql/pg_hba.conf}" \
        "$@"
fi
exec docker-entrypoint.sh "$@"
