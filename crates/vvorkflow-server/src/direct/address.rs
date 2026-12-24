//! The route to another engine: `HOST:PORT`, where `HOST` is a DNS name, an
//! IPv4 literal or a bracketed IPv6 literal. A name stays a name in each
//! saved route and resolves again at each connection, so a new IP of the
//! other computer does not need a new pairing. The pinned certificate, not
//! the address, identifies the other engine (`docs/architecture/peers.md`).
use std::fmt;
use std::future::Future;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::str::FromStr;
use std::time::Duration;

use futures_util::StreamExt;
use futures_util::stream::FuturesUnordered;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

const EXAMPLES: &str = "Use a host name or an IP address with a port, such as build-box:7879, \
                        100.64.0.2:7879 or [fd7a:115c:a1e0::1]:7879.";

/// The time that each address has before the next one starts, while the
/// earlier attempts go on (RFC 8305, "Connection Attempt Delay").
const STAGGER: Duration = Duration::from_millis(250);

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct DirectAddress {
    host: Host,
    port: u16,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum Host {
    Ip(IpAddr),
    // ASCII lowercase, so one name has one spelling.
    Name(String),
}

impl DirectAddress {
    pub fn port(&self) -> u16 {
        self.port
    }

    /// The socket address of an IP literal. A name has none until it
    /// resolves.
    pub fn socket(&self) -> Option<SocketAddr> {
        match self.host {
            Host::Ip(ip) => Some(SocketAddr::new(ip, self.port)),
            Host::Name(_) => None,
        }
    }

    /// Each usable socket address of this route, in the order to try. The
    /// caller names the route in an error.
    pub(crate) async fn resolve(&self, resolver: &impl Resolve) -> Result<Vec<SocketAddr>, String> {
        let name = match &self.host {
            Host::Ip(ip) => return Ok(vec![SocketAddr::new(*ip, self.port)]),
            Host::Name(name) => name,
        };
        let found = resolver
            .resolve(name, self.port)
            .await
            .map_err(|e| e.to_string())?;
        let usable = interleave(found.into_iter().filter(|a| usable(a.ip())).collect());
        if usable.is_empty() {
            return Err("The name has no usable IP address.".into());
        }
        Ok(usable)
    }

    /// Each usable socket address of this route, from the resolver of the
    /// operating system.
    pub async fn lookup(&self) -> Result<Vec<SocketAddr>, String> {
        self.resolve(&System).await
    }

    /// A TCP connection to the first address of this route that answers.
    pub(crate) async fn connect(&self) -> Result<tokio::net::TcpStream, String> {
        let addresses = self.lookup().await?;
        first_answer(addresses, tokio::net::TcpStream::connect)
            .await
            .map_err(|e| e.to_string())
    }
}

impl From<SocketAddr> for DirectAddress {
    fn from(address: SocketAddr) -> Self {
        Self {
            host: Host::Ip(address.ip()),
            port: address.port(),
        }
    }
}

fn usable(ip: IpAddr) -> bool {
    let ip = ip.to_canonical();
    !ip.is_unspecified() && !ip.is_multicast()
}

impl FromStr for DirectAddress {
    type Err = String;

    fn from_str(value: &str) -> Result<Self, String> {
        if let Ok(socket) = value.parse::<SocketAddr>() {
            return (usable(socket.ip()) && socket.port() != 0)
                .then(|| socket.into())
                .ok_or_else(|| EXAMPLES.into());
        }
        let (host, port) = value.rsplit_once(':').ok_or(EXAMPLES)?;
        let port = port
            .parse::<u16>()
            .ok()
            .filter(|p| *p != 0)
            .ok_or(EXAMPLES)?;
        if !is_name(host) {
            return Err(EXAMPLES.into());
        }
        Ok(Self {
            host: Host::Name(host.to_ascii_lowercase()),
            port,
        })
    }
}

/// A DNS name of ASCII labels (RFC 1123), which may end with a dot. An
/// underscore is allowed for the names of local resolvers. A name whose last
/// label is a number is an incomplete IPv4 literal to some resolvers, so it
/// is refused (the "ends in a number" rule of the WHATWG URL standard).
fn is_name(host: &str) -> bool {
    let name = host.strip_suffix('.').unwrap_or(host);
    let label = |l: &str| {
        (1..=63).contains(&l.len())
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    let number = |l: &str| match l.strip_prefix("0x").or_else(|| l.strip_prefix("0X")) {
        Some(hex) => hex.bytes().all(|b| b.is_ascii_hexdigit()),
        None => l.bytes().all(|b| b.is_ascii_digit()),
    };
    (1..=253).contains(&name.len())
        && name.split('.').all(label)
        && !name.rsplit('.').next().is_some_and(number)
}

impl fmt::Display for DirectAddress {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.host {
            Host::Ip(ip) => SocketAddr::new(*ip, self.port).fmt(f),
            Host::Name(name) => write!(f, "{name}:{}", self.port),
        }
    }
}

// The text form, which also reads each saved socket address of an older
// version.
impl Serialize for DirectAddress {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for DirectAddress {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer)?
            .parse()
            .map_err(serde::de::Error::custom)
    }
}

/// A name lookup. The operating system resolves each name in the app, and a
/// test gives fixed answers.
pub(crate) trait Resolve {
    fn resolve(
        &self,
        name: &str,
        port: u16,
    ) -> impl Future<Output = io::Result<Vec<SocketAddr>>> + Send;
}

/// The resolver of the operating system, with its search domains, hosts
/// file and local names.
pub(crate) struct System;

impl Resolve for System {
    async fn resolve(&self, name: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
        Ok(tokio::net::lookup_host((name, port)).await?.collect())
    }
}

/// The order of the attempts: the family of the first answer first, then
/// the two families in turn, each in the order of the resolver (RFC 8305,
/// section 4). The resolver already sorts by RFC 6724.
fn interleave(addresses: Vec<SocketAddr>) -> Vec<SocketAddr> {
    let mut unique = Vec::with_capacity(addresses.len());
    for address in addresses {
        if !unique.contains(&address) {
            unique.push(address);
        }
    }
    let Some(first) = unique.first().map(SocketAddr::is_ipv6) else {
        return unique;
    };
    let mut order = Vec::with_capacity(unique.len());
    let (same, other): (Vec<_>, Vec<_>) = unique.into_iter().partition(|a| a.is_ipv6() == first);
    let (mut same, mut other) = (same.into_iter(), other.into_iter());
    loop {
        match (same.next(), other.next()) {
            (None, None) => return order,
            (a, b) => order.extend(a.into_iter().chain(b)),
        }
    }
}

/// The first attempt that succeeds. An attempt starts when the one before
/// it fails, or after [`STAGGER`] while the earlier ones go on (RFC 8305,
/// section 5). The caller sets the deadline of the whole connection.
pub(crate) async fn first_answer<T, F>(
    addresses: Vec<SocketAddr>,
    mut attempt: impl FnMut(SocketAddr) -> F,
) -> io::Result<T>
where
    F: Future<Output = io::Result<T>>,
{
    let mut waiting = addresses.into_iter();
    let mut running = FuturesUnordered::new();
    let mut failure = None;
    loop {
        match waiting.next() {
            Some(address) => running.push(attempt(address)),
            None if running.is_empty() => {
                return Err(failure.unwrap_or_else(|| io::ErrorKind::NotFound.into()));
            }
            None => {}
        }
        // Wait for an answer, a failure, or the turn of the next address.
        tokio::select! {
            result = running.next() => match result {
                Some(Ok(value)) => return Ok(value),
                Some(Err(e)) => failure = Some(e),
                None => {}
            },
            () = tokio::time::sleep(STAGGER), if !waiting.as_slice().is_empty() => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::time::Instant;

    fn address(text: &str) -> Result<DirectAddress, String> {
        text.parse()
    }

    #[test]
    fn a_route_is_a_name_or_an_ip_literal_with_a_port() {
        for (text, shown) in [
            ("build-box:7879", "build-box:7879"),
            ("Build-Box:7879", "build-box:7879"),
            ("host.tail1234.ts.net:7879", "host.tail1234.ts.net:7879"),
            ("host.example.:7879", "host.example.:7879"),
            ("my_pc:7879", "my_pc:7879"),
            ("localhost:7879", "localhost:7879"),
            ("100.64.0.2:7879", "100.64.0.2:7879"),
            ("[fd7a:115c:a1e0::1]:7879", "[fd7a:115c:a1e0::1]:7879"),
            ("127.0.0.1:7879", "127.0.0.1:7879"),
        ] {
            let parsed = address(text).unwrap();
            assert_eq!(parsed.to_string(), shown, "{text}");
            assert_eq!(address(shown).unwrap(), parsed, "{text}");
        }
        assert_eq!(
            address("100.64.0.2:7879").unwrap().socket(),
            Some("100.64.0.2:7879".parse().unwrap())
        );
        assert_eq!(address("build-box:7879").unwrap().socket(), None);
    }

    #[test]
    fn a_route_refuses_what_no_engine_can_listen_on() {
        for text in [
            "",
            "build-box",
            "build-box:",
            "build-box:0",
            "build-box:65536",
            ":7879",
            "0.0.0.0:7879",
            "[::]:7879",
            "224.0.0.1:7879",
            "[ff02::1]:7879",
            "100.64.0.2:0",
            "fd7a:115c:a1e0::1:7879",
            "[fd7a:115c:a1e0::1:7879",
            "wss://build-box:7879",
            "-build:7879",
            "build-:7879",
            "build box:7879",
            "bü.example:7879",
            "a..b:7879",
            "1.2.3:7879",
            "10.1:7879",
            "0x7f:7879",
            "host.0x1F:7879",
            "user@build-box:7879",
            "build-box:7879/path",
        ] {
            assert!(address(text).is_err(), "{text}");
        }
        assert!(address(&format!("{}:1", "a".repeat(64))).is_err());
        assert!(address(&format!("{}:1", "a".repeat(63))).is_ok());
        let long = vec!["a".repeat(63); 4].join(".");
        assert!(address(&format!("{long}:1")).is_err());
        assert!(address(&format!("{}:1", &long[..253])).is_ok());
    }

    #[test]
    fn a_saved_socket_address_of_an_older_version_reads_as_a_route() {
        let old: Vec<SocketAddr> =
            serde_json::from_str(r#"["100.64.0.2:7879","[fd7a::1]:7879"]"#).unwrap();
        let text = serde_json::to_string(&old).unwrap();
        let routes: Vec<DirectAddress> = serde_json::from_str(&text).unwrap();
        assert_eq!(serde_json::to_string(&routes).unwrap(), text);
        let named: DirectAddress = serde_json::from_str(r#""Build-Box:7879""#).unwrap();
        assert_eq!(
            serde_json::to_string(&named).unwrap(),
            r#""build-box:7879""#
        );
        assert!(serde_json::from_str::<DirectAddress>(r#""0.0.0.0:7879""#).is_err());
    }

    struct Fixed(io::Result<Vec<&'static str>>, Mutex<Vec<String>>);

    impl Fixed {
        fn new(answer: io::Result<Vec<&'static str>>) -> Self {
            Self(answer, Mutex::default())
        }
    }

    impl Resolve for Fixed {
        async fn resolve(&self, name: &str, port: u16) -> io::Result<Vec<SocketAddr>> {
            self.1.lock().unwrap().push(format!("{name} {port}"));
            match &self.0 {
                Ok(list) => Ok(list
                    .iter()
                    .map(|a| SocketAddr::new(a.parse().unwrap(), port))
                    .collect()),
                Err(e) => Err(io::Error::new(e.kind(), e.to_string())),
            }
        }
    }

    fn sockets(list: &[&str]) -> Vec<SocketAddr> {
        list.iter().map(|a| a.parse().unwrap()).collect()
    }

    #[tokio::test]
    async fn a_name_resolves_at_each_use_in_interleaved_families() {
        let resolver = Fixed::new(Ok(vec![
            "fd7a::1",
            "fd7a::2",
            "fd7a::1",
            "100.64.0.2",
            "0.0.0.0",
            "::",
            "224.0.0.1",
            "100.64.0.3",
            "fd7a::3",
        ]));
        let route = address("build-box:7879").unwrap();
        let order = route.resolve(&resolver).await.unwrap();
        assert_eq!(
            order,
            sockets(&[
                "[fd7a::1]:7879",
                "100.64.0.2:7879",
                "[fd7a::2]:7879",
                "100.64.0.3:7879",
                "[fd7a::3]:7879",
            ])
        );
        route.resolve(&resolver).await.unwrap();
        assert_eq!(*resolver.1.lock().unwrap(), ["build-box 7879"; 2]);
        let v4_first = Fixed::new(Ok(vec!["100.64.0.2", "fd7a::1", "fd7a::2"]));
        assert_eq!(
            route.resolve(&v4_first).await.unwrap(),
            sockets(&["100.64.0.2:7879", "[fd7a::1]:7879", "[fd7a::2]:7879"])
        );
    }

    #[tokio::test]
    async fn an_ip_literal_never_asks_the_resolver() {
        let resolver = Fixed::new(Ok(vec![]));
        let route = address("[fd7a:115c:a1e0::1]:7879").unwrap();
        assert_eq!(
            route.resolve(&resolver).await.unwrap(),
            sockets(&["[fd7a:115c:a1e0::1]:7879"])
        );
        assert!(resolver.1.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_name_without_a_usable_address_is_an_error() {
        let route = address("build-box:7879").unwrap();
        let none = Fixed::new(Ok(vec!["0.0.0.0", "ff02::1"]));
        assert_eq!(
            route.resolve(&none).await.unwrap_err(),
            "The name has no usable IP address."
        );
        let failed = Fixed::new(Err(io::Error::other("no such host")));
        assert_eq!(route.resolve(&failed).await.unwrap_err(), "no such host");
    }

    type Log = Arc<Mutex<Vec<(u64, String)>>>;

    /// An attempt that answers after `delay` milliseconds, or fails.
    fn attempt(
        log: &Log,
        start: Instant,
        answers: &'static [(&'static str, u64, bool)],
    ) -> impl FnMut(SocketAddr) -> std::pin::Pin<Box<dyn Future<Output = io::Result<String>>>> {
        let log = log.clone();
        move |address| {
            let log = log.clone();
            let (_, delay, ok) = *answers
                .iter()
                .find(|(a, ..)| a.parse::<SocketAddr>().unwrap() == address)
                .unwrap();
            Box::pin(async move {
                let at = |start: Instant| start.elapsed().as_millis() as u64;
                log.lock()
                    .unwrap()
                    .push((at(start), format!("start {address}")));
                tokio::time::sleep(Duration::from_millis(delay)).await;
                if ok {
                    Ok(address.to_string())
                } else {
                    Err(io::Error::from(io::ErrorKind::ConnectionRefused))
                }
            })
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_address_gives_the_next_one_its_turn_and_keeps_its_own() {
        const ANSWERS: &[(&str, u64, bool)] = &[
            ("[fd7a::1]:7879", 10_000, true),
            ("100.64.0.2:7879", 400, true),
            ("[fd7a::2]:7879", 10, true),
        ];
        let log = Log::default();
        let start = Instant::now();
        let order = sockets(&["[fd7a::1]:7879", "100.64.0.2:7879", "[fd7a::2]:7879"]);
        let won = first_answer(order, attempt(&log, start, ANSWERS))
            .await
            .unwrap();
        // The third attempt starts at 500 ms and answers at 510 ms, before
        // the second one at 650 ms.
        assert_eq!(won, "[fd7a::2]:7879");
        assert_eq!(start.elapsed(), Duration::from_millis(510));
        assert_eq!(
            *log.lock().unwrap(),
            [
                (0, "start [fd7a::1]:7879".to_string()),
                (250, "start 100.64.0.2:7879".to_string()),
                (500, "start [fd7a::2]:7879".to_string()),
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_address_starts_the_next_one_at_once() {
        const ANSWERS: &[(&str, u64, bool)] =
            &[("[fd7a::1]:7879", 5, false), ("100.64.0.2:7879", 20, true)];
        let log = Log::default();
        let start = Instant::now();
        let order = sockets(&["[fd7a::1]:7879", "100.64.0.2:7879"]);
        let won = first_answer(order, attempt(&log, start, ANSWERS))
            .await
            .unwrap();
        assert_eq!(won, "100.64.0.2:7879");
        assert_eq!(start.elapsed(), Duration::from_millis(25));
    }

    #[tokio::test(start_paused = true)]
    async fn the_last_failure_is_the_error_when_no_address_answers() {
        const ANSWERS: &[(&str, u64, bool)] = &[
            ("[fd7a::1]:7879", 300, false),
            ("100.64.0.2:7879", 5, false),
        ];
        let log = Log::default();
        let start = Instant::now();
        let order = sockets(&["[fd7a::1]:7879", "100.64.0.2:7879"]);
        let error = first_answer(order, attempt(&log, start, ANSWERS))
            .await
            .unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::ConnectionRefused);
        assert_eq!(start.elapsed(), Duration::from_millis(300));
        let empty = first_answer(Vec::new(), attempt(&log, start, ANSWERS))
            .await
            .unwrap_err();
        assert_eq!(empty.kind(), io::ErrorKind::NotFound);
    }

    #[tokio::test]
    async fn a_name_connects_on_loopback() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let accept = tokio::spawn(async move { listener.accept().await.map(|_| ()) });
        let route = address(&format!("localhost:{port}")).unwrap();
        route.connect().await.unwrap();
        accept.await.unwrap().unwrap();
    }
}
