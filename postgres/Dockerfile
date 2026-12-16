# Official PostgreSQL 18 image with gosu rebuilt from its pinned 1.20 release
# commit using a supported Go toolchain. Older bases shipped gosu 1.19 with
# moby/sys/user 0.1.0 (GO-2026-6686); upstream 1.20 fixes that module but is
# still built with Go 1.24.6 (as the current base ships it), so it is rebuilt
# here with Go 1.26.12 (stdlib CVE-2026-97044, CVE-2026-97047, CVE-2026-97048,
# CVE-2026-97049, CVE-2026-97053). libxml2 (>= 2.13.9-r5), OpenSSL runtime libraries and
# busybox/busybox-binsh/ssl_client (>= 1.37.0-r32, CVE-2026-140044) are
# floor-pinned for security fixes.
FROM docker.io/library/golang:1.26.12-trixie@sha256:d4ca7b1da911392371dfaa6475e733b7a6426da36ab8d28ccc7b0899c8191cf9 AS gosu
# tianon/gosu tag 1.20
ARG GOSU_COMMIT=29b939aa5bd4dc588af765b8248f6e39150d2565
WORKDIR /src
# Build flags follow upstream's Dockerfile; go.sum and the Go checksum database
# verify module contents. x/sys 0.44.0 fixes CVE-2026-39824 (upstream pins 0.1.0).
RUN git init -q . \
    && git fetch -q --depth 1 https://github.com/tianon/gosu.git "$GOSU_COMMIT" \
    && git checkout -q FETCH_HEAD \
    && test "$(git rev-parse HEAD)" = "$GOSU_COMMIT" \
    && go get golang.org/x/sys@v0.44.0 \
    && go mod verify \
    && CGO_ENABLED=0 go build -trimpath -ldflags '-d -w' -o /gosu . \
    && /gosu --version \
    && /gosu nobody id

FROM docker.io/library/postgres:18-alpine@sha256:160c9d77c84f677c94b26bd4756374f9e5a482a2d225b727776e4d8ad864bf58
RUN apk add --no-cache \
    'libxml2>=2.13.9-r5' \
    'libcrypto3>=3.5.9-r1' \
    'libssl3>=3.5.9-r1' \
    'busybox>=1.37.0-r32' \
    'busybox-binsh>=1.37.0-r32' \
    'ssl_client>=1.37.0-r32'
# PostgreSQL 18 images default PGDATA to /var/lib/postgresql/18/docker and refuse to
# start when data sits at the older mount path. Pinning the old path keeps every
# existing volume mount and layout; a PostgreSQL 17 volume is then refused by the
# server until tools/migrate-postgres-17-to-18.sh has converted it.
ENV PGDATA=/var/lib/postgresql/data
COPY --from=gosu /gosu /usr/local/bin/gosu
ENV GOSU_VERSION=1.20
COPY init/ /docker-entrypoint-initdb.d/
COPY pg-tls-entrypoint.sh /usr/local/bin/pg-tls-entrypoint.sh
COPY pg_hba.conf /etc/postgresql/pg_hba.conf
RUN chmod 0755 /docker-entrypoint-initdb.d/01-create-app-role.sh /usr/local/bin/pg-tls-entrypoint.sh \
    && chmod 0644 /etc/postgresql/pg_hba.conf
# TLS-only server: see pg-tls-entrypoint.sh. The container refuses to start without its TLS secrets.
ENTRYPOINT ["pg-tls-entrypoint.sh"]
CMD ["postgres"]
