//! Seam test: the backend's database connection with `sslmode=verify-full`. A throwaway PostgreSQL 18 container runs
//! with the bundled image's TLS entrypoint, HBA rules and settings; the backend must connect when the server
//! certificate chains to the private CA it trusts and refuse a server whose certificate is signed by another CA.
//! Needs podman and bash. The container name prefix can be changed with PG_TEST_PREFIX.
use super::create_pool;
use std::{
    path::{Path, PathBuf},
    process::Command,
    time::{Duration, Instant},
};
use uuid::Uuid;

const IMAGE: &str = "docker.io/library/postgres:18-trixie@sha256:32f5fdbf4d27ebe0d4552313126a593400f40b21bff207e43617b2305838bce3";

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().to_path_buf()
}

fn slashed(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn run(program: &str, args: &[&str]) -> String {
    let output = Command::new(program).args(args).output().unwrap_or_else(|error| panic!("{program} is required: {error}"));
    assert!(output.status.success(), "{program} {args:?} failed: {}", String::from_utf8_lossy(&output.stderr));
    String::from_utf8(output.stdout).unwrap().trim().to_owned()
}

fn generate_certs(dir: &Path) {
    run(&std::env::var("TEST_BASH").unwrap_or_else(|_| "bash".into()), &[&slashed(&repo_root().join("tools/gen-db-certs.sh")), &slashed(dir)]);
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct TlsDatabase {
    name: String,
    port: u16,
}

impl TlsDatabase {
    fn start(certs: &Path) -> Self {
        let prefix = std::env::var("PG_TEST_PREFIX").unwrap_or_else(|_| "inventorymgr-tls-test".into());
        let name = format!("{prefix}-{}", Uuid::new_v4().simple());
        let postgres = repo_root().join("postgres");
        let mount = |source: PathBuf, target: &str| format!("{}:{target}:ro,z", slashed(&source));
        run(
            "podman",
            &[
                "run", "--detach", "--rm", "--name", &name, "--publish", "127.0.0.1::5432",
                "--env", "POSTGRES_HOST_AUTH_METHOD=trust", "--env", "PG_HBA_FILE=/etc/postgresql/pg_hba.test.conf",
                "--volume", &mount(certs.join("server.crt"), "/run/secrets/db_server_crt"),
                "--volume", &mount(certs.join("server.key"), "/run/secrets/db_server_key"),
                "--volume", &mount(postgres.join("pg-tls-entrypoint.sh"), "/usr/local/bin/pg-tls-entrypoint.sh"),
                "--volume", &mount(postgres.join("pg_hba.test.conf"), "/etc/postgresql/pg_hba.test.conf"),
                "--entrypoint", "pg-tls-entrypoint.sh", IMAGE, "postgres",
            ],
        );
        let mut database = Self { port: 0, name };
        let binding = run("podman", &["port", &database.name, "5432/tcp"]);
        database.port = binding.rsplit(':').next().unwrap().parse().unwrap();
        database
    }

    fn url(&self, root_cert: &Path) -> String {
        let mut url = url::Url::parse(&format!("postgresql://postgres@127.0.0.1:{}/postgres", self.port)).unwrap();
        url.query_pairs_mut().append_pair("sslmode", "verify-full").append_pair("sslrootcert", &root_cert.to_string_lossy());
        url.to_string()
    }
}

impl Drop for TlsDatabase {
    fn drop(&mut self) {
        let _ = Command::new("podman").args(["rm", "--force", &self.name]).output();
    }
}

#[tokio::test]
#[ignore = "needs podman and bash; run with --include-ignored"]
async fn verify_full_accepts_the_private_ca_and_refuses_any_other() {
    let scratch = Scratch(repo_root().join("backend-rust/target").join(format!("tls-test-{}", Uuid::new_v4().simple())));
    let (trusted, stranger) = (scratch.0.join("trusted"), scratch.0.join("stranger"));
    generate_certs(&trusted);
    generate_certs(&stranger);
    let database = TlsDatabase::start(&trusted);

    let deadline = Instant::now() + Duration::from_secs(60);
    let pool = loop {
        match create_pool(&database.url(&trusted.join("ca.crt"))).await {
            Ok(pool) => break pool,
            Err(_) if Instant::now() < deadline => tokio::time::sleep(Duration::from_millis(250)).await,
            Err(error) => panic!("backend could not connect with the right CA: {error}"),
        }
    };
    let encrypted: bool = sqlx::query_scalar("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()").fetch_one(&pool).await.unwrap();
    assert!(encrypted, "the backend connection is not encrypted");

    let refused = create_pool(&database.url(&stranger.join("ca.crt"))).await.expect_err("accepted a certificate from a CA it does not trust");
    let message = refused.to_string().to_lowercase();
    assert!(message.contains("certificate") || message.contains("unknownissuer"), "refused for the wrong reason: {refused}");
}
