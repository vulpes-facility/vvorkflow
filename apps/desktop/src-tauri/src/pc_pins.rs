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
    pub address: DirectAddress,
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
    /// The address to connect to: the host name, or else the IP.
    pub fn route(&self) -> DirectAddress {
        self.host
            .clone()
            .unwrap_or_else(|| DirectAddress::from(self.address))
    }

    pub fn computer(&self) -> Computer {
        Computer {
            id: format!("{:x}", Sha256::digest(self.certificate.as_bytes())),
            name: self.name.clone(),
            address: self.route(),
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
        assert_eq!(read[0].route().to_string(), "build-box:7879");
        assert_eq!(read[0].computer().address.to_string(), "build-box:7879");
        let old = r#"[{"name":"Box","address":"100.64.0.2:7879","certificate":"c"}]"#;
        let read: Vec<Pin> = serde_json::from_str(old).unwrap();
        assert_eq!(read[0].route().to_string(), "100.64.0.2:7879");
        assert!(!serde_json::to_string(&read).unwrap().contains("host"));
    }
}
