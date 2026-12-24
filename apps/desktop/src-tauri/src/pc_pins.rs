//! The saved PCs of the Android app, in `pcs.json`. The file keeps an IP of
//! each PC, so that an earlier version of the app still reads it, and a host
//! name goes in a field that an earlier version ignores.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::net::SocketAddr;
use vvorkflow_server::DirectAddress;

/// A saved PC as the WebView sees it: no certificate.
#[derive(Clone, Serialize)]
pub struct Computer {
    pub id: String,
    pub name: String,
    pub address: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Pin {
    pub name: String,
    /// The IP and port that pairing reached.
    pub address: SocketAddr,
    /// The host name that the user entered, which resolves again at each
    /// connection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host: Option<DirectAddress>,
    pub certificate: String,
}

impl Pin {
    /// The address to connect to: the host name, or else the IP. A saved IP
    /// that cannot be a route is refused.
    pub fn route(&self) -> Result<DirectAddress, String> {
        let ip = DirectAddress::try_from(self.address)?;
        Ok(self.host.clone().unwrap_or(ip))
    }

    pub fn computer(&self) -> Computer {
        Computer {
            id: format!("{:x}", Sha256::digest(self.certificate.as_bytes())),
            name: self.name.clone(),
            address: self
                .host
                .as_ref()
                .map_or_else(|| self.address.to_string(), DirectAddress::to_string),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // The pin of 0.17.0.
    #[derive(Deserialize)]
    #[allow(dead_code)]
    struct EarlierPin {
        name: String,
        address: SocketAddr,
        certificate: String,
    }

    #[test]
    fn an_earlier_app_reads_a_pin_with_a_host_name_and_this_app_reads_an_earlier_pin() {
        let pin = Pin {
            name: "Box".into(),
            address: "100.64.0.2:7879".parse().unwrap(),
            host: Some("Build-Box:7879".parse().unwrap()),
            certificate: "certificate".into(),
        };
        let text = serde_json::to_string(&[&pin]).unwrap();
        let earlier: Vec<EarlierPin> = serde_json::from_str(&text).unwrap();
        assert_eq!(earlier[0].address, pin.address);
        let read: Vec<Pin> = serde_json::from_str(&text).unwrap();
        assert_eq!(read[0].route().unwrap().to_string(), "build-box:7879");
        assert_eq!(read[0].computer().address, "build-box:7879");
        let old = r#"[{"name":"Box","address":"100.64.0.2:7879","certificate":"c"}]"#;
        let read: Vec<Pin> = serde_json::from_str(old).unwrap();
        assert_eq!(read[0].route().unwrap().to_string(), "100.64.0.2:7879");
        assert!(!serde_json::to_string(&read).unwrap().contains("host"));
    }

    #[test]
    fn a_saved_ip_that_cannot_be_a_route_is_refused() {
        for address in [
            "0.0.0.0:7879",
            "[::ffff:0.0.0.0]:7879",
            "[ff02::1]:7879",
            "127.0.0.1:0",
        ] {
            let pin = Pin {
                name: "Box".into(),
                address: address.parse().unwrap(),
                host: Some("build-box:7879".parse().unwrap()),
                certificate: "c".into(),
            };
            assert!(pin.route().is_err(), "{address}");
        }
    }
}
