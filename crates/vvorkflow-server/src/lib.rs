//! The engine process, `vvorkflow-server`: it serves one engine on a local
//! endpoint to the app core of the desktop app. Each connection carries
//! WebSocket frames; a text frame holds one JSON message of the envelope of
//! `vvorkflow-protocol`. `docs/architecture.md` gives the rules.

// The one way to put a file in its place at once, which the app core uses
// too.
pub mod atomic_file;
mod client;
mod direct;
/// Programs that a test writes and runs at once, which no fork keeps busy.
#[cfg(test)]
#[path = "../../vvorkflow-engine/tests/support/programs.rs"]
mod programs;
#[cfg(any(unix, feature = "host"))]
mod secret;

pub use client::{EngineClient, STREAM_LIMIT, StreamSink};
#[cfg(feature = "host")]
pub use client::{TransferClient, TransferLifetime, TransferTarget};
pub use direct::{
    Device, DirectAddress, DirectClient, Pair, Prompt, direct_address, listen_address,
    validate_certificate,
};
#[cfg(feature = "host")]
pub mod agent_tools;
#[cfg(feature = "host")]
mod connection;
#[cfg(feature = "host")]
mod display;
#[cfg(feature = "host")]
mod endpoint;
#[cfg(feature = "host")]
mod hidden;
#[cfg(feature = "host")]
mod host;
#[cfg(feature = "host")]
mod ide;
#[cfg(feature = "host")]
pub use ide::spawn::run_agent;
#[cfg(feature = "host")]
mod local_engines;
#[cfg(feature = "host")]
mod loose;
#[cfg(feature = "host")]
mod mailbox;
#[cfg(feature = "host")]
mod remote;
#[cfg(feature = "host")]
mod router;
#[cfg(feature = "host")]
mod search;
#[cfg(feature = "host")]
mod sharing;
#[cfg(feature = "host")]
pub use direct::{DirectListener, Permission, Permissions, access};
#[cfg(all(windows, feature = "host"))]
pub use endpoint::server_process;
#[cfg(feature = "host")]
pub use endpoint::{ClientStream, Endpoint, Listener, ServerStream};
#[cfg(feature = "host")]
pub use hidden::HiddenStore;
#[cfg(feature = "host")]
pub use host::*;
#[cfg(feature = "host")]
pub use local_engines::{EngineStatus, LocalEngine, local_engines};
#[cfg(feature = "host")]
pub use mailbox::{
    cli,
    peers::{Credential, configure_connections, configure_mail},
    status_line,
};
#[cfg(feature = "host")]
pub use remote::{Remote, RemoteListener, Token, loopback_endpoint};
#[cfg(feature = "host")]
pub use router::EngineRouter;
#[cfg(feature = "host")]
pub use vvorkflow_engine::PROFILE_DIR;

/// The version of the release of this engine, which names its endpoint
/// (`docs/architecture.md`, "Engine versions").
pub const ENGINE_VERSION: &str = env!("VVORKFLOW_ENGINE_VERSION");

/// The build label for display only. Use ENGINE_VERSION for comparisons.
pub const BUILD_LABEL: &str = env!("VVORKFLOW_BUILD_LABEL");

/// The largest message that each reader of a connection takes, the engine
/// and the app core: 32 MiB, because the JSON of a text of 4 MiB, in
/// `file.write` and in the answer of `file.read`, can have 24 MiB.
pub const MAX_MESSAGE: usize = 32 * 1024 * 1024;
