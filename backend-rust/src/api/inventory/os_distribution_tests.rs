use axum::http::StatusCode;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

use super::os_distribution::{bucket_of, ordered_names, Bucket};
use super::sorting_tests::{Browser, Database};
use crate::api::deps::AppState;

struct SeedRow {
    name: &'static str,
    os_distribution: Option<&'static str>,
    os_family: Option<&'static str>,
    raw_sql_os_dist: bool,
}

const FULL_SEED: &[SeedRow] = &[
    SeedRow { name: "vm-ubuntu-lts", os_distribution: Some("Ubuntu 22.04 LTS"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-ubuntu-upper", os_distribution: Some("UBUNTU 24.04"), os_family: None, raw_sql_os_dist: false },
    SeedRow { name: "vm-ubuntu-ws", os_distribution: Some("Ubuntu 22.04  "), os_family: None, raw_sql_os_dist: true },
    SeedRow { name: "vm-debian", os_distribution: Some("Debian 12 Bookworm"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-rhel", os_distribution: Some("RHEL 9.2 Enterprise"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-redhat", os_distribution: Some("Red Hat Enterprise Linux 9"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-alma", os_distribution: Some("AlmaLinux 9.3"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-rocky", os_distribution: Some("Rocky Linux 9"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-centos", os_distribution: Some("CentOS Stream 9"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-oracle", os_distribution: Some("Oracle Linux 8"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-sles", os_distribution: Some("SLES 15 SP5"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-opensuse", os_distribution: Some("openSUSE Leap 15"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-fedora", os_distribution: Some("Fedora 40"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-srv-2022", os_distribution: Some("Server 2022 Datacenter"), os_family: Some("windows"), raw_sql_os_dist: false },
    SeedRow { name: "vm-srv-2019", os_distribution: Some("Server 2019 Standard"), os_family: Some("windows"), raw_sql_os_dist: false },
    SeedRow { name: "vm-win-srv-2022", os_distribution: Some("Windows Server 2022"), os_family: Some("windows"), raw_sql_os_dist: false },
    SeedRow { name: "vm-win-srv-ws", os_distribution: Some("  Server 2022 Datacenter"), os_family: Some("windows"), raw_sql_os_dist: true },
    SeedRow { name: "vm-win-11", os_distribution: Some("Windows 11 Pro"), os_family: Some("windows"), raw_sql_os_dist: false },
    SeedRow { name: "vm-arch", os_distribution: Some("Arch Linux"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-null", os_distribution: None, os_family: None, raw_sql_os_dist: false },
    SeedRow { name: "vm-blank", os_distribution: Some(""), os_family: None, raw_sql_os_dist: false },
];

async fn setup_admin(state: &AppState) -> Browser {
    let mut client = Browser::default();
    let (status, _) = client
        .request(
            state,
            "POST",
            "/auth/setup",
            Some(json!({"email": "admin@example.com", "password": "admin-password"})),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);
    client
}

async fn create_vm(
    client: &mut Browser,
    state: &AppState,
    name: &str,
    os_distribution: Option<&str>,
    os_family: Option<&str>,
) {
    let mut payload = json!({
        "name": name,
        "platform": "vmware",
        "cluster": "c1",
        "status": "running",
        "criticality": "medium",
        "cpu_cores": 2,
        "memory_mb": 2048,
    });
    if let Some(dist) = os_distribution {
        payload["os_distribution"] = json!(dist);
    }
    if let Some(family) = os_family {
        payload["os_family"] = json!(family);
    }
    let (status, body) = client.request(state, "POST", "/vms", Some(payload)).await;
    assert_eq!(status, StatusCode::CREATED, "failed to create {name}: {body}");
}

async fn seed_all(client: &mut Browser, state: &AppState) {
    for row in FULL_SEED {
        let initial_dist = if row.raw_sql_os_dist { None } else { row.os_distribution };
        create_vm(client, state, row.name, initial_dist, row.os_family).await;
        if row.raw_sql_os_dist {
            sqlx::query("UPDATE vms SET os_distribution = $1 WHERE name = $2")
                .bind(row.os_distribution)
                .bind(row.name)
                .execute(&state.pool)
                .await
                .unwrap();
        }
    }
}

fn item_names(body: &Value) -> BTreeSet<String> {
    body["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["name"].as_str().unwrap().to_owned())
        .collect()
}

fn url_encode(s: &str) -> String {
    s.replace(' ', "%20")
}

#[tokio::test]
async fn test_db_os_distribution_rust_sql_parity() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    let mut expected_by_bucket: HashMap<Bucket, BTreeSet<String>> = HashMap::new();
    for row in FULL_SEED {
        let bucket = bucket_of(row.os_distribution);
        expected_by_bucket
            .entry(bucket)
            .or_default()
            .insert(row.name.to_owned());
    }

    let mut total_across_buckets = 0usize;
    for (bucket, name) in ordered_names() {
        let path = format!("/vms?limit=200&os_distribution={}", url_encode(name));
        let (status, body) = client.request(&state, "GET", &path, None).await;
        assert_eq!(status, StatusCode::OK, "bucket {name} failed: {body}");
        let actual = item_names(&body);
        let expected = expected_by_bucket.get(&bucket).cloned().unwrap_or_default();
        assert_eq!(actual, expected, "mismatch for bucket {name}");
        assert_eq!(body["total"].as_u64().unwrap() as usize, actual.len());
        total_across_buckets += actual.len();
    }

    assert_eq!(total_across_buckets, FULL_SEED.len());
}

#[tokio::test]
async fn test_db_os_distribution_facet_order_and_empty_db() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;

    // Empty DB returns []
    let (status, empty_facet) = client.request(&state, "GET", "/vms/os-distributions", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty_facet, json!([]));

    // Subset DB returns only present buckets in table order, then Other, then Undefined
    create_vm(&mut client, &state, "sub-win", Some("Windows 11 Pro"), Some("windows")).await;
    create_vm(&mut client, &state, "sub-arch", Some("Arch Linux"), Some("linux")).await;
    create_vm(&mut client, &state, "sub-null", None, None).await;
    create_vm(&mut client, &state, "sub-ubuntu", Some("Ubuntu 22.04 LTS"), Some("linux")).await;

    let (status, subset_facet) = client.request(&state, "GET", "/vms/os-distributions", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        subset_facet,
        json!(["Ubuntu", "Windows", "Other", "Undefined"])
    );

    // Full seed adds all remaining buckets in exact table order
    seed_all(&mut client, &state).await;
    let (status, full_facet) = client.request(&state, "GET", "/vms/os-distributions", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        full_facet,
        json!([
            "Ubuntu",
            "Debian",
            "RHEL",
            "AlmaLinux",
            "Rocky Linux",
            "CentOS",
            "Oracle Linux",
            "SUSE",
            "Fedora",
            "Windows Server",
            "Windows",
            "Other",
            "Undefined"
        ])
    );
}
