use crate::{
    api::deps::revoke_user_sessions,
    core::{error::Error, security::hash_password},
    models::user::User,
    schemas::auth,
};
use chrono::Utc;
use serde_json::json;
use sqlx::PgPool;
use std::{
    fs::OpenOptions,
    io::{self, BufRead, IsTerminal, Write},
};
use uuid::Uuid;

const USAGE: &str = "\
Usage:
  inventorymgr-backend
  inventorymgr-backend admin create <email>
  inventorymgr-backend admin reset-password <email>";

#[derive(Debug, PartialEq, Eq)]
pub enum AdminCommand {
    Create { email: String },
    ResetPassword { email: String },
}

pub fn parse_args<I>(args: I) -> Result<Option<AdminCommand>, String>
where
    I: IntoIterator<Item = String>,
{
    let mut iter = args.into_iter();
    let _bin = iter.next();
    let Some(first) = iter.next() else {
        return Ok(None);
    };
    if first != "admin" {
        return Err(USAGE.to_owned());
    }
    let sub = iter.next();
    let email = iter.next();
    if iter.next().is_some() {
        return Err(USAGE.to_owned());
    }
    match (sub.as_deref(), email) {
        (Some("create"), Some(email)) => Ok(Some(AdminCommand::Create { email })),
        (Some("reset-password"), Some(email)) => Ok(Some(AdminCommand::ResetPassword { email })),
        _ => Err(USAGE.to_owned()),
    }
}

fn validation_err(err: Error) -> String {
    match err {
        Error::Invalid(msg) | Error::Internal(msg) => msg,
    }
}

#[cfg(unix)]
struct EchoGuard;

#[cfg(unix)]
impl EchoGuard {
    fn disable() -> Result<Self, String> {
        let status = std::process::Command::new("stty")
            .arg("-echo")
            .status()
            .map_err(|e| format!("Failed to disable terminal echo: {e}"))?;
        if !status.success() {
            return Err("Failed to disable terminal echo".into());
        }
        Ok(Self)
    }
}

#[cfg(unix)]
impl Drop for EchoGuard {
    fn drop(&mut self) {
        let _ = std::process::Command::new("stty").arg("echo").status();
        eprintln!();
    }
}

fn read_line_password<R: BufRead>(reader: &mut R) -> Result<String, String> {
    let mut line = String::new();
    let bytes = reader
        .read_line(&mut line)
        .map_err(|e| format!("Failed to read password: {e}"))?;
    if bytes == 0 {
        return Err("No password provided on stdin".into());
    }
    if line.ends_with('\n') {
        line.pop();
        if line.ends_with('\r') {
            line.pop();
        }
    }
    Ok(line)
}

fn read_password_from_tty() -> Result<String, String> {
    let stdin = io::stdin();
    let mut locked = stdin.lock();
    #[cfg(unix)]
    let _guard = EchoGuard::disable()?;
    eprint!("New password: ");
    io::stderr().flush().map_err(|e| e.to_string())?;
    let first = read_line_password(&mut locked)?;
    eprintln!();
    eprint!("Confirm password: ");
    io::stderr().flush().map_err(|e| e.to_string())?;
    let second = read_line_password(&mut locked)?;
    #[cfg(unix)]
    drop(_guard);
    #[cfg(not(unix))]
    eprintln!();
    if first != second {
        return Err("Passwords do not match".into());
    }
    Ok(first)
}

fn read_password() -> Result<String, String> {
    let stdin = io::stdin();
    if stdin.is_terminal() {
        read_password_from_tty()
    } else {
        let mut locked = stdin.lock();
        read_line_password(&mut locked)
    }
}

fn write_audit_json<W: Write>(writer: &mut W, action: &str, user: &User) -> io::Result<()> {
    let event = json!({
        "ts": Utc::now().to_rfc3339(),
        "target": "audit",
        "action": action,
        "actor": "operator",
        "user_id": user.id,
        "email": user.email,
    });
    writeln!(writer, "{event}")
}

fn emit_audit(action: &str, user: &User) {
    let _ = write_audit_json(&mut io::stderr().lock(), action, user);
    match OpenOptions::new().write(true).open("/proc/1/fd/1") {
        Ok(mut pid1_stdout) => {
            if let Err(err) = write_audit_json(&mut pid1_stdout, action, user) {
                eprintln!(
                    "Warning: failed to write audit event to /proc/1/fd/1 ({err}); audit line went only to this terminal"
                );
            }
        }
        Err(err) => {
            eprintln!(
                "Warning: could not open /proc/1/fd/1 ({err}); audit line went only to this terminal"
            );
        }
    }
}

pub async fn create_admin(pool: &PgPool, email: &str, password: &str) -> Result<User, String> {
    let email = auth::email(email).map_err(validation_err)?;
    auth::password(password).map_err(validation_err)?;
    let hash = hash_password(password)?;
    let user = sqlx::query_as::<_, User>(
        "INSERT INTO users(id,email,password_hash,role,is_active,auth_source,preferences,created_at,updated_at) \
         VALUES($1,$2,$3,'admin',true,'local','{}',now(),now()) RETURNING *",
    )
    .bind(Uuid::new_v4())
    .bind(&email)
    .bind(hash)
    .fetch_one(pool)
    .await
    .map_err(|e| {
        if e.as_database_error().is_some_and(|db| db.is_unique_violation()) {
            format!("User email already exists: {email}")
        } else {
            format!("Database error: {e}")
        }
    })?;
    emit_audit("admin_create", &user);
    Ok(user)
}

async fn prepare_reset_target(pool: &PgPool, email: &str) -> Result<User, String> {
    let email = auth::email(email).map_err(validation_err)?;
    let user = sqlx::query_as::<_, User>("SELECT * FROM users WHERE email=$1")
        .bind(&email)
        .fetch_optional(pool)
        .await
        .map_err(|e| format!("Database error: {e}"))?
        .ok_or_else(|| format!("User not found: {email}"))?;
    if user.auth_source != "local" {
        return Err(format!(
            "Cannot reset password for non-local user (auth_source={}): {}",
            user.auth_source, user.email
        ));
    }
    if !user.is_active {
        eprintln!(
            "Warning: user {} is inactive; password will be reset but is_active remains false",
            user.email
        );
    }
    Ok(user)
}

async fn apply_reset_password(pool: &PgPool, user: &User, password: &str) -> Result<User, String> {
    auth::password(password).map_err(validation_err)?;
    let hash = hash_password(password)?;
    let updated = sqlx::query_as::<_, User>(
        "UPDATE users SET password_hash=$2, updated_at=now() WHERE id=$1 RETURNING *",
    )
    .bind(user.id)
    .bind(hash)
    .fetch_one(pool)
    .await
    .map_err(|e| format!("Database error: {e}"))?;
    revoke_user_sessions(pool, updated.id)
        .await
        .map_err(|e| e.message)?;
    emit_audit("admin_password_reset", &updated);
    Ok(updated)
}

#[cfg(test)]
pub async fn reset_password(pool: &PgPool, email: &str, password: &str) -> Result<User, String> {
    let user = prepare_reset_target(pool, email).await?;
    apply_reset_password(pool, &user, password).await
}

pub async fn run(pool: &PgPool, command: AdminCommand) -> Result<(), String> {
    match command {
        AdminCommand::Create { email } => {
            let _ = auth::email(&email).map_err(validation_err)?;
            let password = read_password()?;
            let user = create_admin(pool, &email, &password).await?;
            println!("Created admin user {} ({})", user.email, user.id);
        }
        AdminCommand::ResetPassword { email } => {
            let user = prepare_reset_target(pool, &email).await?;
            let password = read_password()?;
            let updated = apply_reset_password(pool, &user, &password).await?;
            println!("Reset password for {} ({})", updated.email, updated.id);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn args(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn parse_args_handles_server_and_admin_subcommands() {
        assert_eq!(parse_args(args(&["inventorymgr-backend"])).unwrap(), None);
        assert_eq!(
            parse_args(args(&["inventorymgr-backend", "admin", "create", "ops@example.com"]))
                .unwrap(),
            Some(AdminCommand::Create {
                email: "ops@example.com".into()
            })
        );
        assert_eq!(
            parse_args(args(&[
                "inventorymgr-backend",
                "admin",
                "reset-password",
                "ops@example.com"
            ]))
            .unwrap(),
            Some(AdminCommand::ResetPassword {
                email: "ops@example.com".into()
            })
        );
    }

    #[test]
    fn parse_args_rejects_invalid_invocations() {
        for bad in [
            &["inventorymgr-backend", "unknown"][..],
            &["inventorymgr-backend", "admin"][..],
            &["inventorymgr-backend", "admin", "create"][..],
            &["inventorymgr-backend", "admin", "create", "a@b.com", "extra"][..],
            &["inventorymgr-backend", "admin", "promote", "a@b.com"][..],
        ] {
            assert!(parse_args(args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn read_line_password_strips_newline_without_trimming_spaces() {
        let mut cursor = Cursor::new(b"  secret pass  \r\n");
        assert_eq!(read_line_password(&mut cursor).unwrap(), "  secret pass  ");

        let mut empty = Cursor::new(b"");
        assert!(read_line_password(&mut empty).is_err());
    }

    #[test]
    fn write_audit_json_writes_expected_single_line_event() {
        let user = User {
            id: Uuid::new_v4(),
            email: "ops@example.com".into(),
            password_hash: "argon2-secret-hash".into(),
            role: crate::models::user::UserRole::Admin,
            is_active: true,
            auth_source: "local".into(),
            preferences: json!({}),
            created_at: Utc::now(),
            updated_at: Utc::now(),
        };
        let mut buf = Vec::new();
        write_audit_json(&mut buf, "admin_create", &user).unwrap();
        let line = String::from_utf8(buf).unwrap();
        assert_eq!(line.lines().count(), 1);
        assert!(!line.contains("argon2-secret-hash"));

        let parsed: serde_json::Value = serde_json::from_str(line.trim()).unwrap();
        assert_eq!(parsed["target"], "audit");
        assert_eq!(parsed["action"], "admin_create");
        assert_eq!(parsed["actor"], "operator");
        assert_eq!(parsed["user_id"], user.id.to_string());
        assert_eq!(parsed["email"], "ops@example.com");
        assert!(parsed.get("password").is_none());
        assert!(parsed.get("password_hash").is_none());
        chrono::DateTime::parse_from_rfc3339(parsed["ts"].as_str().unwrap()).unwrap();
    }
}
