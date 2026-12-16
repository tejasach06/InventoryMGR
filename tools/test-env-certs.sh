#!/usr/bin/env bash
# Seam test for `just env`: it must create a private CA and a database server certificate, and rerunning it must
# keep the CA. Runs the real justfile recipe in a scratch copy so nothing in the repository changes.
set -Eeuo pipefail
export MSYS_NO_PATHCONV=1
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok: %s\n' "$*"; }
sha() { sha256sum "$1" | cut -d' ' -f1; }

mkdir -p "$SCRATCH/tools"
cp "$REPO/justfile" "$REPO/.env.example" "$SCRATCH/"
for script in "$REPO"/tools/gen-db-certs.sh; do [[ ! -f $script ]] || cp "$script" "$SCRATCH/tools/"; done
cd "$SCRATCH"

just env > env.out 2>&1 || { cat env.out >&2; fail 'just env failed'; }
for file in ca.crt ca.key server.crt server.key; do
    [[ -s certs/$file ]] || fail "just env did not create certs/$file"
done
pass 'just env creates certs/{ca.crt,ca.key,server.crt,server.key}'

openssl verify -CAfile certs/ca.crt certs/server.crt > /dev/null || fail 'server certificate is not signed by the generated CA'
pass 'generated CA signs the server certificate'

san="$(openssl x509 -in certs/server.crt -noout -ext subjectAltName)"
for name in 'DNS:db' 'DNS:inventorymgr-db' 'DNS:localhost' 'IP Address:127.0.0.1'; do
    grep -q "$name" <<< "$san" || fail "server certificate SAN lacks $name (got: $san)"
done
pass 'SANs cover db, inventorymgr-db, localhost and 127.0.0.1'

openssl x509 -in certs/server.crt -noout -checkend 86400 > /dev/null || fail 'server certificate expires within a day'
openssl x509 -in certs/ca.crt -noout -text | grep -q 'CA:TRUE' || fail 'CA certificate is not marked CA:TRUE'
openssl x509 -in certs/server.crt -noout -text | grep -q 'CA:FALSE' || fail 'server certificate must not be a CA'
pass 'server certificate is valid and is not a CA'

ca_before="$(sha certs/ca.crt)"; ca_key_before="$(sha certs/ca.key)"; server_before="$(sha certs/server.crt)"
just env > env.out 2>&1 || { cat env.out >&2; fail 'second just env failed'; }
[[ $(sha certs/ca.crt) == "$ca_before" && $(sha certs/ca.key) == "$ca_key_before" ]] || fail 'rerunning just env replaced the existing CA'
[[ $(sha certs/server.crt) == "$server_before" ]] || fail 'rerunning just env replaced the existing server certificate'
pass 'rerunning just env keeps the CA and server certificate'

rm certs/server.crt certs/server.key
just env > env.out 2>&1 || { cat env.out >&2; fail 'just env after deleting the server certificate failed'; }
[[ $(sha certs/ca.crt) == "$ca_before" ]] || fail 'reissuing the server certificate replaced the CA'
openssl verify -CAfile certs/ca.crt certs/server.crt > /dev/null || fail 'reissued server certificate is not signed by the existing CA'
pass 'deleting the server certificate reissues it under the same CA (rotation)'

for file in ca.key server.key; do
    (cd "$REPO" && git check-ignore -q "certs/$file") || fail "certs/$file is not gitignored"
done
pass 'certs/ is gitignored'
