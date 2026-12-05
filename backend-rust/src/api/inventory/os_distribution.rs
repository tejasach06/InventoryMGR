#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Bucket {
    Ubuntu,
    Debian,
    Rhel,
    AlmaLinux,
    RockyLinux,
    CentOs,
    OracleLinux,
    Suse,
    Fedora,
    WindowsServer,
    Windows,
    Other,
    Undefined,
}

const RULES: &[(Bucket, &str, &[&str])] = &[
    (Bucket::Ubuntu, "Ubuntu", &["%ubuntu%"]),
    (Bucket::Debian, "Debian", &["%debian%"]),
    (Bucket::Rhel, "RHEL", &["%rhel%", "%red hat%"]),
    (Bucket::AlmaLinux, "AlmaLinux", &["%alma%"]),
    (Bucket::RockyLinux, "Rocky Linux", &["%rocky%"]),
    (Bucket::CentOs, "CentOS", &["%centos%"]),
    (Bucket::OracleLinux, "Oracle Linux", &["%oracle%"]),
    (Bucket::Suse, "SUSE", &["%suse%", "%sles%"]),
    (Bucket::Fedora, "Fedora", &["%fedora%"]),
    (Bucket::WindowsServer, "Windows Server", &["%windows server%", "server 20%"]),
    (Bucket::Windows, "Windows", &["%windows%"]),
];

fn matches_ilike(lower: &str, pattern: &str) -> bool {
    if let Some(inner) = pattern.strip_prefix('%').and_then(|s| s.strip_suffix('%')) {
        lower.contains(inner)
    } else if let Some(prefix) = pattern.strip_suffix('%') {
        lower.starts_with(prefix)
    } else {
        lower == pattern
    }
}

pub fn ordered_names() -> impl Iterator<Item = (Bucket, &'static str)> {
    RULES
        .iter()
        .map(|&(b, name, _)| (b, name))
        .chain([(Bucket::Other, "Other"), (Bucket::Undefined, "Undefined")])
}

pub fn canonical(name: &str) -> Option<Bucket> {
    ordered_names()
        .find(|&(_, canonical_name)| name.eq_ignore_ascii_case(canonical_name))
        .map(|(b, _)| b)
}

pub fn is_valid(name: &str) -> bool {
    canonical(name).is_some()
}

const SQL_TRIMMED: &str = r"btrim(coalesce(v.os_distribution,''), E' \t\r\n')";

fn trim_ws(s: &str) -> &str {
    s.trim_matches(|c| matches!(c, ' ' | '\t' | '\r' | '\n'))
}

fn any_pattern_sql<'a>(patterns: impl IntoIterator<Item = &'a &'static str>) -> String {
    patterns
        .into_iter()
        .map(|p| format!("{SQL_TRIMMED} ILIKE '{p}'"))
        .collect::<Vec<_>>()
        .join(" OR ")
}

pub fn predicate(bucket: Bucket) -> String {
    match bucket {
        Bucket::Undefined => format!("{SQL_TRIMMED}=''"),
        Bucket::Other => {
            let all = any_pattern_sql(RULES.iter().flat_map(|(_, _, ps)| *ps));
            format!("{SQL_TRIMMED}<>'' AND NOT ({all})")
        }
        _ => {
            let idx = RULES.iter().position(|(b, _, _)| *b == bucket).unwrap();
            let own_ps = RULES[idx].2;
            let own = any_pattern_sql(own_ps);
            let own_wrapped = if own_ps.len() > 1 {
                format!("({own})")
            } else {
                own
            };
            if idx == 0 {
                own_wrapped
            } else {
                let earlier = any_pattern_sql(RULES[..idx].iter().flat_map(|(_, _, ps)| *ps));
                format!("{own_wrapped} AND NOT ({earlier})")
            }
        }
    }
}

pub fn facet_values(rows: impl IntoIterator<Item = Option<String>>) -> Vec<&'static str> {
    let seen: std::collections::HashSet<Bucket> =
        rows.into_iter().map(|r| bucket_of(r.as_deref())).collect();
    ordered_names()
        .filter(|(b, _)| seen.contains(b))
        .map(|(_, name)| name)
        .collect()
}

pub fn bucket_of(raw: Option<&str>) -> Bucket {
    let Some(s) = raw.map(trim_ws).filter(|s| !s.is_empty()) else {
        return Bucket::Undefined;
    };
    let lower = s.to_lowercase();
    for &(bucket, _, patterns) in RULES {
        if patterns.iter().any(|p| matches_ilike(&lower, p)) {
            return bucket;
        }
    }
    Bucket::Other
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_ubuntu_sample() {
        assert_eq!(bucket_of(Some("Ubuntu 22.04 LTS")), Bucket::Ubuntu);
    }

    #[test]
    fn maps_all_sample_and_family_values() {
        assert_eq!(bucket_of(Some("RHEL 9.2 Enterprise")), Bucket::Rhel);
        assert_eq!(bucket_of(Some("Red Hat Enterprise Linux 9")), Bucket::Rhel);
        assert_eq!(bucket_of(Some("AlmaLinux 9.3")), Bucket::AlmaLinux);
        assert_eq!(bucket_of(Some("Rocky Linux 9")), Bucket::RockyLinux);
        assert_eq!(bucket_of(Some("CentOS Stream 9")), Bucket::CentOs);
        assert_eq!(bucket_of(Some("Oracle Linux 8")), Bucket::OracleLinux);
        assert_eq!(bucket_of(Some("SLES 15 SP5")), Bucket::Suse);
        assert_eq!(bucket_of(Some("openSUSE Leap 15")), Bucket::Suse);
        assert_eq!(bucket_of(Some("Fedora 40")), Bucket::Fedora);
        assert_eq!(bucket_of(Some("Debian 12 Bookworm")), Bucket::Debian);
        assert_eq!(bucket_of(Some("Server 2022 Datacenter")), Bucket::WindowsServer);
        assert_eq!(bucket_of(Some("Server 2019 Standard")), Bucket::WindowsServer);
        assert_eq!(bucket_of(Some("Windows Server 2022")), Bucket::WindowsServer);
        assert_eq!(bucket_of(Some("Windows 11 Pro")), Bucket::Windows);
    }

    #[test]
    fn maps_other_and_undefined_and_is_case_insensitive() {
        assert_eq!(bucket_of(None), Bucket::Undefined);
        assert_eq!(bucket_of(Some("")), Bucket::Undefined);
        assert_eq!(bucket_of(Some("   \t  ")), Bucket::Undefined);
        assert_eq!(bucket_of(Some("Arch Linux")), Bucket::Other);
        assert_eq!(bucket_of(Some("UBUNTU 24.04")), Bucket::Ubuntu);
        assert_eq!(bucket_of(Some("server 2022 datacenter")), Bucket::WindowsServer);
        assert_eq!(bucket_of(Some("  Server 2022 Datacenter")), Bucket::WindowsServer);
    }

    #[test]
    fn canonical_and_is_valid_match_case_insensitively() {
        assert_eq!(canonical("ubuntu"), Some(Bucket::Ubuntu));
        assert_eq!(canonical("WINDOWS SERVER"), Some(Bucket::WindowsServer));
        assert_eq!(canonical("other"), Some(Bucket::Other));
        assert_eq!(canonical("undefined"), Some(Bucket::Undefined));
        assert_eq!(canonical("bsd"), None);
        assert!(is_valid("rhel"));
        assert!(!is_valid("bsd"));
    }

    #[test]
    fn facet_values_orders_table_then_other_then_undefined() {
        let rows = vec![
            Some("Windows 11".into()),
            Some("Ubuntu 22.04".into()),
            Some("Server 2022 Datacenter".into()),
            Some("Arch Linux".into()),
            None,
            Some("   ".into()),
            Some("Ubuntu 24.04".into()),
        ];
        assert_eq!(
            facet_values(rows),
            vec!["Ubuntu", "Windows Server", "Windows", "Other", "Undefined"]
        );
    }

    #[test]
    fn bucket_of_trims_only_ascii_space_tab_cr_lf() {
        assert_eq!(
            bucket_of(Some("\tServer 2022 Datacenter\r\n")),
            Bucket::WindowsServer
        );
        assert_eq!(bucket_of(Some(" \t\r\n ")), Bucket::Undefined);
        assert_eq!(bucket_of(Some("\u{00A0}")), Bucket::Other);
    }

    #[test]
    fn predicate_trims_explicit_whitespace_set() {
        assert_eq!(
            predicate(Bucket::Ubuntu),
            r"btrim(coalesce(v.os_distribution,''), E' \t\r\n') ILIKE '%ubuntu%'"
        );
        assert_eq!(
            predicate(Bucket::Undefined),
            r"btrim(coalesce(v.os_distribution,''), E' \t\r\n')=''"
        );
        assert!(predicate(Bucket::Other)
            .starts_with(r"btrim(coalesce(v.os_distribution,''), E' \t\r\n')<>'' AND NOT ("));
    }

    #[test]
    fn predicate_enforces_first_match_wins_and_null_safety() {
        let ubuntu = predicate(Bucket::Ubuntu);
        assert!(ubuntu.contains(r"btrim(coalesce(v.os_distribution,''), E' \t\r\n') ILIKE '%ubuntu%'"));
        assert!(!ubuntu.contains("AND NOT"));

        let windows = predicate(Bucket::Windows);
        assert!(windows.contains(r"btrim(coalesce(v.os_distribution,''), E' \t\r\n') ILIKE '%windows%'"));
        assert!(windows.contains("AND NOT ("));
        assert!(windows.contains("'%windows server%'"));
        assert!(windows.contains("'server 20%'"));

        assert_eq!(
            predicate(Bucket::Undefined),
            r"btrim(coalesce(v.os_distribution,''), E' \t\r\n')=''"
        );

        let other = predicate(Bucket::Other);
        assert!(other.contains(r"btrim(coalesce(v.os_distribution,''), E' \t\r\n')<>''"));
        assert!(other.contains("AND NOT ("));
        assert!(other.contains("'%ubuntu%'"));
        assert!(other.contains("'%windows%'"));
    }
}
