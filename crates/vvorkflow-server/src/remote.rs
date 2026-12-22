//! The remote access of the engine (`docs/architecture.md`, "Remote
//! access"): a loopback listener for the app and peer mail.

use std::ffi::OsString;
use std::fmt;
use std::net::{Ipv4Addr, SocketAddr};

use subtle::ConstantTimeEq;
use tokio_tungstenite::tungstenite::http::HeaderValue;

/// The current app protocol sends a bearer token over plain WebSocket.
/// Check the destination even for saved settings and native API callers.
pub fn loopback_endpoint(text: &str) -> Result<SocketAddr, &'static str> {
    let address = if let Some(port) = text.strip_prefix("localhost:") {
        port.parse::<u16>()
            .ok()
            .map(|port| SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
    } else {
        text.parse::<SocketAddr>().ok()
    };
    address
        .filter(|a| a.ip().is_loopback() && a.port() != 0)
        .ok_or("The address must be a port on this computer, such as 127.0.0.1:7878.")
}

/// The remote access of an engine: the port on `127.0.0.1`, and the token.
#[derive(Clone, Debug)]
pub struct Remote {
    pub port: u16,
    pub token: Token,
}

impl Remote {
    /// Reads the remote access from the environment: the port in
    /// `VVORKFLOW_REMOTE_PORT`, and the token in `VVORKFLOW_TOKEN`. See
    /// [`Remote::from_values`].
    pub fn from_env() -> Result<Option<Remote>, String> {
        Remote::from_values(
            std::env::var_os("VVORKFLOW_REMOTE_PORT"),
            std::env::var_os("VVORKFLOW_TOKEN"),
        )
    }

    /// The remote access of a port and a token.
    ///
    /// Returns none, with remote access off, when the port is not set or is
    /// empty; then the token does not count. Refuses a port outside 1024 to
    /// 65535, and a token that is missing or not correct ([`Token::new`]).
    pub fn from_values(
        port: Option<OsString>,
        token: Option<OsString>,
    ) -> Result<Option<Remote>, String> {
        let port = port.unwrap_or_default();
        if port.is_empty() {
            return Ok(None);
        }
        let port = port
            .to_str()
            .and_then(|port| port.parse::<u16>().ok())
            .filter(|port| *port >= 1024)
            .ok_or_else(|| "VVORKFLOW_REMOTE_PORT must be a port from 1024 to 65535.".to_owned())?;
        let token = token
            .filter(|token| !token.is_empty())
            .ok_or_else(|| "Remote access needs a token in VVORKFLOW_TOKEN.".to_owned())?;
        let token = Token::new(token.to_str().unwrap_or_default())?;
        Ok(Some(Remote { port, token }))
    }
}

/// The listener of the remote access: a port on a loopback address, and the
/// token that its clients need.
pub struct RemoteListener {
    pub(crate) listener: tokio::net::TcpListener,
    pub(crate) token: Token,
}

impl RemoteListener {
    /// Listens on the port of `remote` on `127.0.0.1`.
    pub async fn bind(remote: Remote) -> Result<RemoteListener, String> {
        let Remote { port, token } = remote;
        let listener = tokio::net::TcpListener::bind((Ipv4Addr::LOCALHOST, port))
            .await
            .map_err(|error| format!("The engine cannot listen on 127.0.0.1:{port}: {error}."))?;
        Ok(RemoteListener { listener, token })
    }

    /// Takes a listener that the caller has bound, such as on port 0 for a
    /// free port: no other program can take the port before the engine
    /// listens. Refuses a listener that is not on a loopback address,
    /// because the token goes over plain WebSocket.
    pub fn new(listener: tokio::net::TcpListener, token: Token) -> Result<RemoteListener, String> {
        let address = listener
            .local_addr()
            .map_err(|error| format!("The engine cannot read its remote address: {error}."))?;
        if !address.ip().is_loopback() {
            return Err(format!(
                "The remote access listens only on this computer, not on {address}."
            ));
        }
        Ok(RemoteListener { listener, token })
    }
}

/// The token of the remote access. Its debug form does not show it, so that
/// no log has it.
#[derive(Clone)]
pub struct Token(String);

impl Token {
    /// Refuses a token that does not have 32 to 256 characters, each a
    /// letter, a digit, `-`, or `_`.
    pub fn new(text: &str) -> Result<Token, String> {
        let valid = (32..=256).contains(&text.len())
            && text
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
        if valid {
            Ok(Token(text.to_owned()))
        } else {
            Err(
                "VVORKFLOW_TOKEN must have 32 to 256 characters, each a letter, a digit, - or _."
                    .to_owned(),
            )
        }
    }

    /// The mail transport never receives the app's bearer credential.
    pub(crate) fn mail_key(&self) -> [u8; 32] {
        use sha2::{Digest, Sha256};
        Sha256::new()
            .chain_update(b"vvorkflow/mail/v1\0")
            .chain_update(self.0.as_bytes())
            .finalize()
            .into()
    }

    /// The value of the header `Authorization` that a client sends.
    pub fn header(&self) -> String {
        format!("Bearer {}", self.0)
    }

    /// The same value as a header. It is always valid, because a token has
    /// only letters, digits, `-`, and `_`.
    pub(crate) fn header_value(&self) -> HeaderValue {
        HeaderValue::from_str(&self.header()).expect("a token has only safe characters")
    }

    /// Whether the header `Authorization` of a handshake holds this token.
    /// The comparison takes the same time for each token of this length.
    pub(crate) fn admits(&self, header: Option<&[u8]>) -> bool {
        header
            .and_then(|value| value.strip_prefix(b"Bearer "))
            .is_some_and(|given| given.ct_eq(self.0.as_bytes()).into())
    }
}

impl fmt::Debug for Token {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("Token(..)")
    }
}

#[cfg(test)]
mod tests {
    use super::{Remote, RemoteListener, Token};

    const TEXT: &str = "abcdefghijklmnopqrstuvwxyz0123456789-_";

    /// A listener on all addresses would send the token to the network. The
    /// socket is bound but does not listen, so it reaches no network.
    #[tokio::test]
    async fn the_remote_access_refuses_a_listener_that_is_not_on_loopback() {
        use socket2::{Domain, Socket, Type};
        let token = || Token::new(TEXT).unwrap();
        let socket = Socket::new(Domain::IPV4, Type::STREAM, None).unwrap();
        socket
            .bind(&std::net::SocketAddr::from(([0, 0, 0, 0], 0)).into())
            .unwrap();
        socket.set_nonblocking(true).unwrap();
        let all = tokio::net::TcpListener::from_std(socket.into()).unwrap();
        let refused = RemoteListener::new(all, token()).err().unwrap();
        assert!(refused.contains("only on this computer"), "{refused}");
        let loopback = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        assert!(RemoteListener::new(loopback, token()).is_ok());
    }

    #[test]
    fn a_token_has_32_to_256_safe_characters() {
        assert!(Token::new(TEXT).is_ok());
        assert!(Token::new(&TEXT[..31]).is_err());
        assert!(Token::new(&"a".repeat(257)).is_err());
        assert!(Token::new(&format!("{TEXT}+")).is_err());
        assert!(Token::new(&format!("{TEXT} ")).is_err());
    }

    #[test]
    fn remote_access_needs_a_port_from_1024_and_a_token() {
        let some = |text: &str| Some(text.into());
        assert!(Remote::from_values(None, some(TEXT)).unwrap().is_none());
        assert!(Remote::from_values(some(""), None).unwrap().is_none());
        let remote = Remote::from_values(some("7878"), some(TEXT))
            .unwrap()
            .unwrap();
        assert_eq!(remote.port, 7878);
        for port in ["80", "65536", "x", " 7878"] {
            assert!(
                Remote::from_values(some(port), some(TEXT)).is_err(),
                "{port}"
            );
        }
        assert!(Remote::from_values(some("7878"), None).is_err());
        assert!(Remote::from_values(some("7878"), some("")).is_err());
        assert!(Remote::from_values(some("7878"), some("short")).is_err());
    }

    #[test]
    fn only_the_same_bearer_token_is_admitted() {
        let token = Token::new(TEXT).unwrap();
        assert!(token.admits(Some(token.header().as_bytes())));
        assert!(!token.admits(None));
        assert!(!token.admits(Some(TEXT.as_bytes())));
        assert!(!token.admits(Some(format!("Bearer {TEXT}x").as_bytes())));
        assert!(!token.admits(Some(format!("bearer {TEXT}").as_bytes())));
        assert_eq!(format!("{token:?}"), "Token(..)");
    }
}
