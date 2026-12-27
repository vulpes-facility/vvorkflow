//! The requests of the display values of the desktop profile, only of the
//! local workbench of that profile, which the display gate checks first.

use std::sync::{Arc, Mutex};

use vvorkflow_protocol::{EngineError, ErrorCode, Request};

use super::dispatch::{Handled, Reader};
use super::{Attached, Shared, refusal};
use crate::display::{DisplayRequest, Store};

/// What the display gate gives a display request of the local workbench.
pub(super) struct DisplayGrant {
    store: Arc<Mutex<Store>>,
    profile: Arc<crate::access::Profile>,
}

/// What the display gate decides for a request.
pub(super) enum Gate {
    /// The request is not of the display values.
    Other,
    Refused,
    Granted(DisplayGrant),
}

/// The display gate: only `/workbench/v1` on the local endpoint of a desktop
/// profile. A direct peer can have a router too. A token has no grant list.
pub(super) fn gate(request: &Request, shared: &Shared, attached: &Attached) -> Gate {
    if !matches!(
        request,
        Request::ReadDisplay(_) | Request::PublishDisplay(_) | Request::InvalidateDisplay(_)
    ) {
        return Gate::Other;
    }
    match shared
        .profile
        .as_ref()
        .filter(|_| attached.remote.is_none() && attached.router.is_some())
    {
        Some(profile) => Gate::Granted(DisplayGrant {
            store: Arc::clone(&shared.display),
            profile: Arc::clone(profile),
        }),
        None => Gate::Refused,
    }
}

/// The refusal of the display gate.
pub(super) fn local_only() -> EngineError {
    refusal(ErrorCode::PermissionDenied, "Local display only.".into())
}

/// Runs a display request with the grant of the gate; the primary engine of
/// the profile writes the values.
pub(super) async fn handle(
    reader: &mut Reader<'_>,
    id: u64,
    request: DisplayRequest,
    grant: Option<DisplayGrant>,
) -> Handled {
    // The gate gives each display request its grant.
    let Some(DisplayGrant { store, profile }) = grant else {
        return reader.answer(id, Err(local_only())).await;
    };
    reader.on_worker(id, move || {
        let mut store = store.lock().unwrap();
        let _primary = profile.writing().map_err(|_| {
            refusal(
                ErrorCode::FailedPrecondition,
                crate::access::SECONDARY.into(),
            )
        })?;
        store.request(request)
    })
}
