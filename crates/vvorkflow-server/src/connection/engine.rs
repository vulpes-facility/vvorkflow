//! The requests that the engine answers by itself, on a blocking thread
//! with a place in the worker pool: a paired device under its grant, and the
//! local app with each grant.

use std::sync::Arc;

use vvorkflow_engine::{Admission, Engine};
use vvorkflow_protocol::{EngineError, Request, Response};

use super::ConnectionGrant;
use super::dispatch::{Handled, Reader};

pub(super) fn handle(reader: &mut Reader<'_>, id: u64, request: Request) -> Handled {
    let engine = Arc::clone(&reader.shared.engine);
    let usage = Arc::clone(&reader.shared.usage);
    let attached = reader.attached;
    let (remote, admission, grant) = (attached.remote, attached.admission, attached.grant());
    reader.on_worker(id, move || {
        let mut response = answer(&engine, request, remote, admission, &grant)?;
        if let Response::Agents(programs) = &mut response {
            usage.for_display(programs);
        }
        Ok(response)
    })
}

/// The answer of the engine to `request` of a connection: of a paired device
/// `remote` under its admission and its grant, or of the local app.
pub(super) fn answer(
    engine: &Engine,
    request: Request,
    remote: Option<[u8; 32]>,
    admission: Option<Admission>,
    grant: &ConnectionGrant,
) -> Result<Response, EngineError> {
    match remote {
        // The grant of the device decides what the folder picker reaches
        // (`vvorkflow_engine::Grant`).
        Some(peer) => engine.handle_granted(
            request,
            &peer,
            admission.unwrap_or_else(|| engine.admission()),
            grant,
        ),
        None => engine.handle(request),
    }
}
