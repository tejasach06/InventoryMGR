#!/usr/bin/env bash
# Create the private CA and the PostgreSQL server certificate in <dir>. Existing material is kept: the CA is never
# replaced, and the server certificate is only reissued (under the same CA) when it is missing, no longer verifies,
# or expires within 30 days. Usage: gen-db-certs.sh <dir>
set -Eeuo pipefail
# Git Bash on Windows would rewrite the leading slash of -subj values as a path.
export MSYS_NO_PATHCONV=1
dir=${1:?usage: gen-db-certs.sh <dir>}
# A native Windows openssl cannot open /c/... paths.
if command -v cygpath > /dev/null; then dir=$(cygpath -m "$dir"); fi
umask 077
mkdir -p "$dir"

if [[ -s $dir/ca.crt && -s $dir/ca.key ]]; then
    echo "CA exists in $dir, keeping it"
else
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
        -keyout "$dir/ca.key" -out "$dir/ca.crt" -subj "/CN=InventoryMGR database CA" \
        -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign 2> /dev/null
    echo "created CA in $dir"
fi

if [[ -s $dir/server.crt && -s $dir/server.key ]] \
    && openssl verify -CAfile "$dir/ca.crt" "$dir/server.crt" > /dev/null 2>&1 \
    && openssl x509 -in "$dir/server.crt" -noout -checkend 2592000 > /dev/null; then
    echo "server certificate in $dir is valid, keeping it"
else
    # db is the Compose service name, inventorymgr-db the Quadlet container name; the rest cover local development.
    printf '%s\n' 'subjectAltName=DNS:db,DNS:inventorymgr-db,DNS:localhost,IP:127.0.0.1,IP:::1' \
        'basicConstraints=critical,CA:FALSE' 'keyUsage=critical,digitalSignature' 'extendedKeyUsage=serverAuth' > "$dir/server.ext"
    openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
        -keyout "$dir/server.key" -out "$dir/server.csr" -subj "/CN=inventorymgr-db" 2> /dev/null
    openssl x509 -req -in "$dir/server.csr" -CA "$dir/ca.crt" -CAkey "$dir/ca.key" -days 365 \
        -set_serial "0x$(openssl rand -hex 16)" -extfile "$dir/server.ext" -out "$dir/server.crt" 2> /dev/null
    rm -f "$dir/server.csr" "$dir/server.ext"
    echo "issued server certificate in $dir"
fi

# The CA certificate and server certificate are public; the keys are not.
chmod 600 "$dir/ca.key" "$dir/server.key"
chmod 644 "$dir/ca.crt" "$dir/server.crt"
