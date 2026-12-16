use rustls::crypto::{aws_lc_rs, CryptoProvider};

/// Makes aws-lc-rs the process-wide rustls provider so ldap3's `ClientConfig::builder()` never has to guess.
/// Idempotent: an already-installed provider is left in place.
pub fn install_crypto_provider() {
    if CryptoProvider::get_default().is_none() {
        let _ = aws_lc_rs::default_provider().install_default();
    }
}

#[cfg(test)]
mod tests {
    use rustls::{crypto::CryptoProvider, ClientConfig, NamedGroup, RootCertStore};

    #[test]
    fn client_config_offers_hybrid_ml_kem_first() {
        super::install_crypto_provider();
        // Same builder ldap3 uses; sqlx builds its config from the same aws-lc-rs provider.
        let config = ClientConfig::builder().with_root_certificates(RootCertStore::empty()).with_no_client_auth();
        let groups: Vec<_> = config.crypto_provider().kx_groups.iter().map(|group| group.name()).collect();
        assert_eq!(groups.first(), Some(&NamedGroup::X25519MLKEM768));
        assert!(groups.contains(&NamedGroup::X25519), "classical fallback must stay offered");
        assert!(CryptoProvider::get_default().is_some());
    }
}
