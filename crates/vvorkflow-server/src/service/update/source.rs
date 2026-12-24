//! Network and signature boundaries for an explicit update command.
use super::error;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use minisign_verify::{PublicKey, Signature};
use reqwest::{Client, Url, redirect};
use std::time::Duration;
use tokio_rustls::rustls;

pub(super) trait ReleaseSource {
    async fn get(&self, url: &str, limit: usize) -> Result<Vec<u8>, String>;
}

fn allowed(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
            )
        )
}

pub(super) struct Github(Client);

impl Github {
    pub fn new() -> Result<Self, String> {
        let mut roots = rustls::RootCertStore::empty();
        roots.add_parsable_certificates(webpki_root_certs::TLS_SERVER_ROOT_CERTS.iter().cloned());
        Self::builder(roots).build().map(Self).map_err(error)
    }

    fn builder(roots: rustls::RootCertStore) -> reqwest::ClientBuilder {
        let tls = rustls::ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        Client::builder()
            .tls_backend_preconfigured(tls)
            .https_only(true)
            .user_agent("vvorkflow-server")
            .referer(false)
            .redirect(redirect::Policy::custom(|attempt| {
                if attempt.previous().len() <= 5 && allowed(attempt.url()) {
                    attempt.follow()
                } else {
                    attempt.stop()
                }
            }))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(120))
    }
}

impl ReleaseSource for Github {
    async fn get(&self, url: &str, limit: usize) -> Result<Vec<u8>, String> {
        let url = Url::parse(url).map_err(error)?;
        if !allowed(&url) {
            return Err("Unexpected release origin.".into());
        }
        let mut response = self
            .0
            .get(url)
            .send()
            .await
            .map_err(|e| error(e.without_url()))?;
        if response.status() != 200 {
            return Err(format!(
                "Release download failed with HTTP {}.",
                response.status()
            ));
        }
        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err("Release file exceeds its size limit.".into());
        }
        let mut data = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|e| error(e.without_url()))? {
            if chunk.len() > limit - data.len() {
                return Err("Release file exceeds its size limit.".into());
            }
            data.extend_from_slice(&chunk);
        }
        Ok(data)
    }
}

pub(super) trait Verifier {
    /// Return the release in the authenticated file comment.
    fn verify(&self, name: &str, data: &[u8], signature: &str) -> Result<String, String>;
}

fn decode(text: &str) -> Result<String, String> {
    String::from_utf8(STANDARD.decode(text.trim()).map_err(error)?).map_err(error)
}

pub(super) fn pinned() -> Result<PublicKey, String> {
    let bundle: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../apps/desktop/src-tauri/tauri.bundle.json"
    ))
    .map_err(error)?;
    let key = bundle["plugins"]["updater"]["pubkey"]
        .as_str()
        .ok_or("Missing updater key.")?;
    PublicKey::decode(&decode(key)?).map_err(error)
}

impl Verifier for PublicKey {
    fn verify(&self, name: &str, data: &[u8], signature: &str) -> Result<String, String> {
        let signature = Signature::decode(&decode(signature)?).map_err(error)?;
        self.verify(data, &signature, false)
            .map_err(|_| format!("Invalid signature for {name}."))?;
        let mut fields = signature.trusted_comment().split('\t');
        let timestamp = fields
            .next()
            .and_then(|s| s.strip_prefix("timestamp:"))
            .and_then(|s| s.parse::<u64>().ok());
        let file = fields.next().and_then(|s| s.strip_prefix("file:"));
        let version = fields.next().and_then(|s| s.strip_prefix("version:"));
        if let (Some(_), Some(file), Some(version), None) =
            (timestamp, file, version, fields.next())
            && file == name
            && !version.is_empty()
        {
            return Ok(version.to_owned());
        }
        Err(format!("Invalid signed file comment for {name}."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Tauri signer with a disposable test key and --app-version 0.17.0.
    #[test]
    fn tauri_signature_binds_raw_bytes_file_name_and_version() {
        let key = PublicKey::decode(&decode("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEZCNDQ4QjMzQUIzOEFFMUQKUldRZHJqaXJNNHRFKzVrNlZqS0NGOGZ3Rnc4TXZ4Z1Z4d0dvc2RwS2xUd3ozcEhwU1B1UjJDQTcK").unwrap()).unwrap();
        let sig = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIHRhdXJpIHNlY3JldCBrZXkKUlVRZHJqaXJNNHRFKzZsTGYzMHdhK3RMNnE4dkZnV0pGYXRzelZXcUdLU0dneDEwRmVtWTNweVQzT1JZYmFxUnRHeVR3amtnOU5CbEpZV29RRUlnMnpONlFFekxVQk1mYmdjPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNzk4MTI0NTc0CWZpbGU6ZW5naW5lLmpzb24JdmVyc2lvbjowLjE3LjAKRXFoN3F0ZVhYcHNhK2ZUZVdlOXNTQUtMaUw0RjlBNkdFUWwvYXhBWFJrK0U0NGlsMkZ5dFdhS2hVVXVtYW9MdXhLUmdpMmJUZ0hUeitmNDAxeXJ3RHc9PQo=";
        let data = b"test\n";
        assert_eq!(
            Verifier::verify(&key, "engine.json", data, sig).unwrap(),
            "0.17.0"
        );
        assert!(Verifier::verify(&key, "engine.json", b"test", sig).is_err());
        assert!(Verifier::verify(&key, "SHA256SUMS", data, sig).is_err());
        assert!(Verifier::verify(&pinned().unwrap(), "engine.json", data, sig).is_err());
    }

    #[tokio::test]
    async fn bound_https_responses_and_stop_outside_the_release_hosts() {
        use rustls::pki_types::PrivatePkcs8KeyDer;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let pair = rcgen::generate_simple_self_signed(vec!["github.com".into()]).unwrap();
        let cert = pair.cert.der().clone();
        let mut roots = rustls::RootCertStore::empty();
        roots.add(cert.clone()).unwrap();
        let key = PrivatePkcs8KeyDer::from(pair.signing_key.serialize_der());
        let config = rustls::ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(vec![cert], key.into())
            .unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(config));
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = Github(
            Github::builder(roots)
                .no_proxy()
                .resolve("github.com", server.local_addr().unwrap())
                .timeout(Duration::from_secs(3))
                .build()
                .unwrap(),
        );
        let task = tokio::spawn(async move {
            for reply in [
                "302 Found\r\nLocation: /file\r\nContent-Length: 0\r\n\r\n",
                "200 OK\r\nContent-Length: 2\r\n\r\nok",
                "200 OK\r\nContent-Length: 3\r\n\r\nbad",
                "200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nok\r\n1\r\n!\r\n0\r\n\r\n",
                "302 Found\r\nLocation: http://github.com/file\r\nContent-Length: 0\r\n\r\n",
            ] {
                let mut stream = acceptor
                    .accept(server.accept().await.unwrap().0)
                    .await
                    .unwrap();
                let mut request = [0; 1024];
                assert!(stream.read(&mut request).await.unwrap() > 0);
                stream
                    .write_all(format!("HTTP/1.1 {reply}").as_bytes())
                    .await
                    .unwrap();
                stream.shutdown().await.unwrap();
            }
        });
        let url = "https://github.com/engine.json";
        assert_eq!(client.get(url, 2).await.unwrap(), b"ok");
        for reason in ["size limit", "size limit", "302"] {
            assert!(client.get(url, 2).await.unwrap_err().contains(reason));
        }
        task.await.unwrap();
    }

    #[test]
    fn restrict_redirects_to_release_hosts() {
        for url in [
            "http://github.com/",
            "https://github.com.example.org/",
            "https://github.com:8443/",
            "https://someone@github.com/",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()));
        }
        assert!(allowed(
            &Url::parse("https://release-assets.githubusercontent.com/a?b").unwrap()
        ));
    }
}
