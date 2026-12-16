# 0001: Hybrid ML-KEM key exchange through aws-lc-rs

Status: accepted (2026-12-15). Tracking issue: #149, client side in #150.

## Context

Recorded TLS traffic can be stored now and decrypted once a quantum computer exists. InventoryMGR carries directory bind traffic (LDAP) and inventory data (PostgreSQL), so the key exchange on those links is the part worth hardening first. Bulk ciphers (AES-256, ChaCha20) are not the weak point; the classical elliptic-curve key exchange is.

The backend's TLS clients (sqlx for PostgreSQL, ldap3 for LDAP) used the `ring` provider through rustls. `ring` has no ML-KEM. The `aws-lc-rs` provider has `X25519MLKEM768`, and rustls offers it first when its `prefer-post-quantum` feature is on.

## Decision

1. Offer hybrid `X25519MLKEM768` (X25519 plus ML-KEM-768) first on every client TLS link, with X25519 as the fallback for servers without post-quantum support. Pure ML-KEM is rejected: older peers cannot negotiate it, and it drops classical protection if ML-KEM is ever broken.
2. Use one crypto provider, `aws-lc-rs`, in the backend. sqlx and ldap3 use their `tls-rustls-aws-lc-rs` features, and `jsonwebtoken` already used `aws_lc_rs`. `main` installs it as the rustls process default, so ldap3's `ClientConfig::builder()` never depends on automatic provider selection (which panics when two providers are compiled in).
3. `rustls` is a direct dependency with `prefer-post-quantum` enabled. sqlx and ldap3 turn off rustls default features, so without it `X25519MLKEM768` is offered last, not first. A unit test in `backend-rust/src/core/tls.rs` fails if it stops being first.
4. `reqwest` was used only for `Url::parse`. It is replaced by the `url` crate, which removes the last `ring` path. The verify gate fails if `cargo tree -i ring` prints anything.
5. The PostgreSQL server must be version 18 or later to accept the hybrid group. PostgreSQL 17's `ssl_ecdh_curve` only takes classical curve names. PostgreSQL 18 replaces it with `ssl_groups`, and ML-KEM also needs a server linked against OpenSSL 3.5 or newer. Until the bundled database moves to 18, the backend-to-database link negotiates X25519.

## Consequences

- The backend image build needs a C toolchain for `aws-lc-sys`. Build tools stay in the builder stage; the runtime stage is unchanged.
- `aws-lc-rs` adds build time and a C dependency, in exchange for dropping `ring`, `reqwest` and the HTTP stack beneath it.
- Browser-to-proxy traffic is outside the backend. Operators enable `X25519MLKEM768` on their reverse proxy (see `docs/RUNBOOK.md`).
- Later bumps of rustls or aws-lc-rs that change group preference are caught by the unit test, not in production.
