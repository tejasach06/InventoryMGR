use aws_lc_rs::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN},
    rand,
};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE, URL_SAFE_NO_PAD},
    Engine,
};
use sha2::{Digest, Sha256};

/// Version prefix of AES-256-GCM tokens. Base64url has no ':', so it can never match a Fernet token.
const PREFIX: &str = "v1:";

fn aead_key(key_b64: &str) -> Option<LessSafeKey> {
    let key = STANDARD.decode(key_b64).ok()?;
    Some(LessSafeKey::new(UnboundKey::new(&AES_256_GCM, &key).ok()?))
}

/// Encrypts with AES-256-GCM under `key_b64` (32 bytes, base64; ENCRYPTION_KEY).
/// Token: `v1:` + base64url(nonce || ciphertext || tag).
pub fn encrypt_secret(value: &str, key_b64: &str) -> String {
    let key = aead_key(key_b64).expect("ENCRYPTION_KEY is validated at startup");
    let mut nonce = [0u8; NONCE_LEN];
    rand::fill(&mut nonce).expect("system RNG");
    let mut buf = value.as_bytes().to_vec();
    key.seal_in_place_append_tag(Nonce::assume_unique_for_key(nonce), Aad::empty(), &mut buf)
        .expect("AES-GCM seal");
    format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode([&nonce[..], &buf].concat()))
}

/// Dispatches on the version prefix. Unprefixed tokens are legacy Fernet keyed from `legacy_secret` (JWT_SECRET).
pub fn decrypt_secret(token: &str, key_b64: &str, legacy_secret: &str) -> Option<String> {
    let Some(body) = token.strip_prefix(PREFIX) else {
        let f = fernet::Fernet::new(&URL_SAFE.encode(Sha256::digest(legacy_secret.as_bytes())))?;
        return String::from_utf8(f.decrypt(token).ok()?).ok();
    };
    let mut buf = URL_SAFE_NO_PAD.decode(body).ok()?;
    if buf.len() < NONCE_LEN {
        return None;
    }
    let mut data = buf.split_off(NONCE_LEN);
    let nonce = Nonce::try_assume_unique_for_key(&buf).ok()?;
    let plain = aead_key(key_b64)?.open_in_place(nonce, Aad::empty(), &mut data).ok()?;
    String::from_utf8(plain.to_vec()).ok()
}

pub fn is_legacy(token: &str) -> bool {
    !token.starts_with(PREFIX)
}

#[cfg(test)]
mod tests {
    use super::*;
    const KEY: &str = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    const OTHER_KEY: &str = "HxweHRwbGhkYFxYVFBMSERAPDg0MCwoJCAcGBQQDAgE=";
    #[test]
    fn new_tokens_roundtrip_with_prefix_and_random_nonce() {
        let a = encrypt_secret("test-bind-password", KEY);
        let b = encrypt_secret("test-bind-password", KEY);
        assert!(a.starts_with("v1:") && !is_legacy(&a));
        assert_ne!(a, b);
        assert_eq!(decrypt_secret(&a, KEY, "unused").as_deref(), Some("test-bind-password"));
    }
    #[test]
    fn new_tokens_survive_legacy_secret_rotation() {
        let token = encrypt_secret("p", KEY);
        assert_eq!(decrypt_secret(&token, KEY, "old-jwt").as_deref(), Some("p"));
        assert_eq!(decrypt_secret(&token, KEY, "rotated-jwt").as_deref(), Some("p"));
    }
    #[test]
    fn wrong_key_and_tampered_ciphertext_return_nothing() {
        let token = encrypt_secret("test-bind-password", KEY);
        assert_eq!(decrypt_secret(&token, OTHER_KEY, "j"), None);
        let mut raw = URL_SAFE_NO_PAD.decode(&token[PREFIX.len()..]).unwrap();
        for i in [0, NONCE_LEN, raw.len() - 1] {
            raw[i] ^= 1;
            let forged = format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(&raw));
            assert_eq!(decrypt_secret(&forged, KEY, "j"), None, "byte {i}");
            raw[i] ^= 1;
        }
        for bad in ["v1:", "v1:AAAA", "v1:!!!", "invalid", ""] {
            assert_eq!(decrypt_secret(bad, KEY, "j"), None, "{bad:?}");
        }
    }
    #[test]
    fn decrypts_python_fernet_credentials() {
        let token = "gAAAAABqyS3OJSziyd30A6DD4r04EV5KwQLQtpV0OUCLyNz5B3RlEFE16Q07enjxOTKJBTfEj-CdXOY-X9t1IDv1KF4ZEW7heb41ZXMItbwarz5jqKDcTPM=";
        assert!(is_legacy(token));
        assert_eq!(
            decrypt_secret(token, KEY, "source-test-secret").as_deref(),
            Some("source-bind-value")
        );
        assert_eq!(decrypt_secret(token, KEY, "rotated-secret"), None);
    }
}
