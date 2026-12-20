FROM docker.io/library/rust:1.100.0-alpine@sha256:8d0e82abfdf9a38071e07cabc5afba4ddbe077631a80e4e742a760c38beadc33 AS build
WORKDIR /build
RUN apk add --no-cache musl-dev
COPY Cargo.toml Cargo.lock ./
COPY vendor ./vendor
COPY src ./src
COPY migrations ./migrations
RUN cargo build --release --locked --jobs 1

FROM docker.io/library/alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk upgrade --no-cache \
    && apk add --no-cache postgresql18-client curl ca-certificates \
    && adduser -D -u 1000 -s /sbin/nologin appuser \
    && install -d -o 1000 -g 1000 /var/lib/inventorymgr/backups
WORKDIR /app
COPY --from=build /build/target/release/inventorymgr-backend /usr/local/bin/inventorymgr-backend
USER appuser
ENV HOST=0.0.0.0 PORT=8000 BACKUP_DIR=/var/lib/inventorymgr/backups PG_BIN_DIR=/usr/libexec/postgresql18
EXPOSE 8000
ENTRYPOINT ["inventorymgr-backend"]
HEALTHCHECK --interval=30s --timeout=3s CMD curl -f http://127.0.0.1:8000/api/health || exit 1
