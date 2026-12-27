//! The mail requests of the workbench: the snapshot and the history of the
//! mail of this computer. A read arms the event `mail.changed`.

use std::sync::Arc;

use vvorkflow_protocol::{ClearMailHistory, Done, ReadMailHistory, Response};

use super::dispatch::{Handled, Reader};

/// A mail request.
pub(super) enum MailWork {
    Read,
    History(ReadMailHistory),
    Clear(ClearMailHistory),
}

impl MailWork {
    /// Whether the request takes a place of the open requests: the snapshot
    /// is in memory, and the history reads its files.
    pub(super) fn takes_place(&self) -> bool {
        match self {
            MailWork::Read => false,
            MailWork::History(_) | MailWork::Clear(_) => true,
        }
    }
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, work: MailWork) -> Handled {
    // The thread of the history reads its encrypted files.
    let history = Arc::clone(&reader.shared.mail);
    match work {
        MailWork::Read => {
            reader.mail.arm();
            let snapshot = reader.shared.mail.snapshot();
            reader.answer(id, Ok(Response::Mail(snapshot))).await
        }
        MailWork::History(read) => {
            // A read arms the same `mail.changed` as `mail.read`.
            reader.mail.arm();
            reader.spawn(id, async move {
                history.read_history(&read).await.map(Response::MailHistory)
            })
        }
        MailWork::Clear(clear) => reader.spawn(id, async move {
            history
                .clear_history(clear.target.as_ref())
                .await
                .map(|()| Response::Done(Done {}))
        }),
    }
}
