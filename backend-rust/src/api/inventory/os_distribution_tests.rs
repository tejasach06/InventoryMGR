use axum::http::StatusCode;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

use super::os_distribution::{bucket_of, facet_values, ordered_names, Bucket};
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
    SeedRow { name: "vm-ubuntu-tab-nl", os_distribution: Some("Ubuntu 22.04\t\n"), os_family: None, raw_sql_os_dist: true },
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
    SeedRow { name: "vm-srv-tab", os_distribution: Some("\tServer 2022 Datacenter"), os_family: Some("windows"), raw_sql_os_dist: true },
    SeedRow { name: "vm-win-11", os_distribution: Some("Windows 11 Pro"), os_family: Some("windows"), raw_sql_os_dist: false },
    SeedRow { name: "vm-arch", os_distribution: Some("Arch Linux"), os_family: Some("linux"), raw_sql_os_dist: false },
    SeedRow { name: "vm-null", os_distribution: None, os_family: None, raw_sql_os_dist: false },
    SeedRow { name: "vm-blank", os_distribution: Some(""), os_family: None, raw_sql_os_dist: false },
    SeedRow { name: "vm-ws-only", os_distribution: Some(" \t "), os_family: None, raw_sql_os_dist: true },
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

    let (status, facet_body) = client
        .request(&state, "GET", "/vms/os-distributions", None)
        .await;
    assert_eq!(status, StatusCode::OK);
    let expected_facet = facet_values(
        FULL_SEED
            .iter()
            .map(|r| r.os_distribution.map(str::to_owned)),
    );
    assert_eq!(facet_body, json!(expected_facet));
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

#[tokio::test]
async fn test_db_os_distribution_multi_eq_and_os_family_and() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    // Multi-value eq is OR
    let (status, body) = client
        .request(
            &state,
            "GET",
            "/vms?limit=200&os_distribution=Ubuntu&os_distribution=Fedora",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        item_names(&body),
        BTreeSet::from([
            "vm-ubuntu-lts".into(),
            "vm-ubuntu-upper".into(),
            "vm-ubuntu-ws".into(),
            "vm-ubuntu-tab-nl".into(),
            "vm-fedora".into(),
        ])
    );

    // Combined with os_family is AND (vm-ubuntu-upper and vm-ubuntu-ws have os_family=None; vm-win-11 has windows)
    let (status, body) = client
        .request(
            &state,
            "GET",
            "/vms?limit=200&os_distribution=Ubuntu&os_distribution=Windows&os_family=linux",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(item_names(&body), BTreeSet::from(["vm-ubuntu-lts".into()]));
}

#[tokio::test]
async fn test_db_os_distribution_neq_keeps_undefined_and_other() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    // neq Ubuntu drops Ubuntu rows and keeps Undefined + Other + all other buckets
    let (status, body) = client
        .request(
            &state,
            "GET",
            "/vms?limit=200&os_distribution=Ubuntu&os_distribution_op=neq",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let expected_without_ubuntu: BTreeSet<String> = [
        "vm-debian",
        "vm-rhel",
        "vm-redhat",
        "vm-alma",
        "vm-rocky",
        "vm-centos",
        "vm-oracle",
        "vm-sles",
        "vm-opensuse",
        "vm-fedora",
        "vm-srv-2022",
        "vm-srv-2019",
        "vm-win-srv-2022",
        "vm-win-srv-ws",
        "vm-srv-tab",
        "vm-win-11",
        "vm-arch",
        "vm-null",
        "vm-blank",
        "vm-ws-only",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    assert_eq!(item_names(&body), expected_without_ubuntu);

    // neq Undefined drops NULL and blank rows
    let (status, body) = client
        .request(
            &state,
            "GET",
            "/vms?limit=200&os_distribution=Undefined&os_distribution_op=neq",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let names = item_names(&body);
    assert!(!names.contains("vm-null"));
    assert!(!names.contains("vm-blank"));
    assert!(!names.contains("vm-ws-only"));
    assert!(names.contains("vm-arch"));
    assert!(names.contains("vm-ubuntu-lts"));
    assert!(names.contains("vm-srv-tab"));
    assert_eq!(names.len(), 21);
}

#[tokio::test]
async fn test_db_os_distribution_validation_and_case_insensitivity() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    let (status, err) = client.request(&state, "GET", "/vms?os_distribution=bsd", None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(err["detail"][0]["loc"], json!(["query", "os_distribution", 0]));

    let (status, body) = client
        .request(&state, "GET", "/vms?limit=200&os_distribution=ubuntu", None)
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        item_names(&body),
        BTreeSet::from([
            "vm-ubuntu-lts".into(),
            "vm-ubuntu-upper".into(),
            "vm-ubuntu-ws".into(),
            "vm-ubuntu-tab-nl".into(),
        ])
    );
}

#[tokio::test]
async fn test_db_os_distribution_export_csv_filters_by_bucket() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    let (status, bytes) = client
        .request_raw(&state, "GET", "/vms/export?os_distribution=Ubuntu", None)
        .await;
    assert_eq!(status, StatusCode::OK);

    let mut reader = csv::Reader::from_reader(bytes.as_slice());
    let headers = reader.headers().unwrap().clone();
    let name_idx = headers.iter().position(|h| h == "name").unwrap();

    let exported_names: BTreeSet<String> = reader
        .records()
        .map(|rec| rec.unwrap()[name_idx].to_owned())
        .collect();
    assert_eq!(
        exported_names,
        BTreeSet::from([
            "vm-ubuntu-lts".into(),
            "vm-ubuntu-upper".into(),
            "vm-ubuntu-ws".into(),
            "vm-ubuntu-tab-nl".into(),
        ])
    );
}

#[tokio::test]
async fn test_db_os_distribution_bulk_edit_and_invalid_filter() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    // Invalid filter value in bulk is rejected
    let (status, err) = client
        .request(
            &state,
            "POST",
            "/vms/bulk",
            Some(json!({
                "filters": {"os_distribution": ["bsd"]},
                "patch": {"owner": "ubuntu-team"}
            })),
        )
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        err["detail"][0]["loc"],
        json!(["body", "filters", "os_distribution", 0])
    );

    // Valid bulk filter updates only Ubuntu VMs
    let (status, bulk_res) = client
        .request(
            &state,
            "POST",
            "/vms/bulk",
            Some(json!({
                "filters": {"os_distribution": ["Ubuntu"]},
                "patch": {"owner": "ubuntu-team"}
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(bulk_res["updated"], 4);
    assert_eq!(bulk_res["failed"], json!([]));

    let (status, all_vms) = client.request(&state, "GET", "/vms?limit=200", None).await;
    assert_eq!(status, StatusCode::OK);
    let updated_names: BTreeSet<String> = all_vms["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|vm| vm["owner"].as_str() == Some("ubuntu-team"))
        .map(|vm| vm["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        updated_names,
        BTreeSet::from([
            "vm-ubuntu-lts".into(),
            "vm-ubuntu-upper".into(),
            "vm-ubuntu-ws".into(),
            "vm-ubuntu-tab-nl".into(),
        ])
    );
}

#[tokio::test]
async fn test_db_os_distribution_facet_auth_viewer_and_unauthenticated() {
    let (_db, state) = Database::start().await;
    let mut admin = setup_admin(&state).await;
    create_vm(&mut admin, &state, "auth-ubuntu", Some("Ubuntu 22.04 LTS"), Some("linux")).await;

    // Unauthenticated rejected, same as /vms/owners
    let mut anon = Browser::default();
    let (owners_status, _) = anon.request(&state, "GET", "/vms/owners", None).await;
    let (dist_status, _) = anon.request(&state, "GET", "/vms/os-distributions", None).await;
    assert_eq!(owners_status, StatusCode::UNAUTHORIZED);
    assert_eq!(dist_status, StatusCode::UNAUTHORIZED);

    // Create viewer user and log in
    let (status, _) = admin
        .request(
            &state,
            "POST",
            "/users",
            Some(json!({
                "email": "viewer@example.com",
                "password": "viewer-password",
                "role": "viewer"
            })),
        )
        .await;
    assert_eq!(status, StatusCode::CREATED);

    let mut viewer = Browser::default();
    let (status, _) = viewer
        .request(
            &state,
            "POST",
            "/auth/login",
            Some(json!({"email": "viewer@example.com", "password": "viewer-password"})),
        )
        .await;
    assert_eq!(status, StatusCode::OK);

    let (owners_status, _) = viewer.request(&state, "GET", "/vms/owners", None).await;
    let (dist_status, dist_body) = viewer
        .request(&state, "GET", "/vms/os-distributions", None)
        .await;
    assert_eq!(owners_status, StatusCode::OK);
    assert_eq!(dist_status, StatusCode::OK);
    assert_eq!(dist_body, json!(["Ubuntu"]));
}

#[tokio::test]
async fn test_db_os_distribution_facet_ignores_os_family_query_param() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    let (status_unscoped, body_unscoped) = client
        .request(&state, "GET", "/vms/os-distributions", None)
        .await;
    assert_eq!(status_unscoped, StatusCode::OK);

    let (status_scoped, body_scoped) = client
        .request(&state, "GET", "/vms/os-distributions?os_family=windows", None)
        .await;
    assert_eq!(status_scoped, StatusCode::OK);

    let expected = json!([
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
    ]);
    assert_eq!(body_unscoped, expected);
    assert_eq!(body_scoped, expected);
}

fn export_csv_names(bytes: &[u8]) -> BTreeSet<String> {
    let mut reader = csv::Reader::from_reader(bytes);
    let headers = reader.headers().unwrap().clone();
    let name_idx = headers.iter().position(|h| h == "name").unwrap();
    reader
        .records()
        .map(|rec| rec.unwrap()[name_idx].to_owned())
        .collect()
}

#[tokio::test]
async fn test_db_os_distribution_export_csv_neq_and_multi_or() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    let (status, neq_bytes) = client
        .request_raw(
            &state,
            "GET",
            "/vms/export?os_distribution=Ubuntu&os_distribution_op=neq",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    let expected_without_ubuntu: BTreeSet<String> = [
        "vm-debian",
        "vm-rhel",
        "vm-redhat",
        "vm-alma",
        "vm-rocky",
        "vm-centos",
        "vm-oracle",
        "vm-sles",
        "vm-opensuse",
        "vm-fedora",
        "vm-srv-2022",
        "vm-srv-2019",
        "vm-win-srv-2022",
        "vm-win-srv-ws",
        "vm-srv-tab",
        "vm-win-11",
        "vm-arch",
        "vm-null",
        "vm-blank",
        "vm-ws-only",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    assert_eq!(export_csv_names(&neq_bytes), expected_without_ubuntu);

    let (status, multi_bytes) = client
        .request_raw(
            &state,
            "GET",
            "/vms/export?os_distribution=Ubuntu&os_distribution=Fedora",
            None,
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        export_csv_names(&multi_bytes),
        BTreeSet::from([
            "vm-ubuntu-lts".into(),
            "vm-ubuntu-upper".into(),
            "vm-ubuntu-ws".into(),
            "vm-ubuntu-tab-nl".into(),
            "vm-fedora".into(),
        ])
    );
}

#[tokio::test]
async fn test_db_os_distribution_bulk_edit_neq_and_explicit_ids() {
    let (_db, state) = Database::start().await;
    let mut client = setup_admin(&state).await;
    seed_all(&mut client, &state).await;

    // Bulk edit with os_distribution_op=neq in filters updates all non-Ubuntu VMs (including Undefined and Other)
    let (status, bulk_res) = client
        .request(
            &state,
            "POST",
            "/vms/bulk",
            Some(json!({
                "filters": {"os_distribution": ["Ubuntu"], "os_distribution_op": "neq"},
                "patch": {"owner": "non-ubuntu-team"}
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK, "bulk neq failed: {bulk_res}");
    assert_eq!(bulk_res["updated"], 20);
    assert_eq!(bulk_res["failed"], json!([]));

    let (status, all_vms) = client.request(&state, "GET", "/vms?limit=200", None).await;
    assert_eq!(status, StatusCode::OK);
    let items = all_vms["items"].as_array().unwrap();
    let updated_names: BTreeSet<String> = items
        .iter()
        .filter(|vm| vm["owner"].as_str() == Some("non-ubuntu-team"))
        .map(|vm| vm["name"].as_str().unwrap().to_owned())
        .collect();
    let expected_without_ubuntu: BTreeSet<String> = [
        "vm-debian",
        "vm-rhel",
        "vm-redhat",
        "vm-alma",
        "vm-rocky",
        "vm-centos",
        "vm-oracle",
        "vm-sles",
        "vm-opensuse",
        "vm-fedora",
        "vm-srv-2022",
        "vm-srv-2019",
        "vm-win-srv-2022",
        "vm-win-srv-ws",
        "vm-srv-tab",
        "vm-win-11",
        "vm-arch",
        "vm-null",
        "vm-blank",
        "vm-ws-only",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    assert_eq!(updated_names, expected_without_ubuntu);

    // Bulk edit by explicit ids still works unchanged
    let explicit_ids: Vec<String> = items
        .iter()
        .filter(|vm| matches!(vm["name"].as_str(), Some("vm-ubuntu-lts" | "vm-fedora")))
        .map(|vm| vm["id"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(explicit_ids.len(), 2);

    let (status, explicit_res) = client
        .request(
            &state,
            "POST",
            "/vms/bulk",
            Some(json!({
                "ids": explicit_ids,
                "patch": {"owner": "explicit-team"}
            })),
        )
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(explicit_res["updated"], 2);
    assert_eq!(explicit_res["failed"], json!([]));

    let (status, all_vms) = client.request(&state, "GET", "/vms?limit=200", None).await;
    assert_eq!(status, StatusCode::OK);
    let explicit_names: BTreeSet<String> = all_vms["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|vm| vm["owner"].as_str() == Some("explicit-team"))
        .map(|vm| vm["name"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(
        explicit_names,
        BTreeSet::from(["vm-ubuntu-lts".into(), "vm-fedora".into()])
    );
}
