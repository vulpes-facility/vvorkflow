//! The requests of the terminal sessions that keep their order: the reader
//! runs each one when it takes it, and none waits for the pseudo-terminal.
//! The engine answers the other requests of the sessions ([`super::engine`]).

use base64::Engine as _;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use vvorkflow_protocol::{
    AttachSession, Done, EngineError, ListSessions, ResizeSession, Response, SessionRef,
    WriteSession,
};

use super::close;
use super::dispatch::{Handled, Reader};

/// A request of a session that keeps its order.
pub(super) enum SessionWork {
    List(ListSessions),
    Attach(AttachSession),
    Detach(SessionRef),
    Hide(SessionRef),
    Write(WriteSession),
    Clear(SessionRef),
    Resize(ResizeSession),
}

pub(super) async fn handle(reader: &mut Reader<'_>, id: u64, work: SessionWork) -> Handled {
    let (engine, attached) = (&reader.shared.engine, reader.attached);
    let value = match work {
        SessionWork::List(list) => return list_sessions(reader, id, list).await,
        SessionWork::Attach(target) => return attach(reader, id, target).await,
        SessionWork::Detach(target) => {
            let mut sessions = attached.sessions();
            if let Some(session) = sessions.get(&target.session)
                && !session.detach_output(attached.client)
            {
                sessions.remove(&target.session);
            }
            Ok(Response::Done(Done {}))
        }
        SessionWork::Hide(target) => {
            let hidden = attached
                .sessions()
                .get(&target.session)
                .is_some_and(|session| session.hide(attached.client));
            if hidden {
                Ok(Response::Done(Done {}))
            } else {
                Err(EngineError::not_found(
                    "The connection is not attached to this session.",
                ))
            }
        }
        SessionWork::Write(write) => base64::engine::general_purpose::STANDARD
            .decode(&write.data)
            .map_err(|error| EngineError::invalid(format!("The data is not Base64: {error}.")))
            .and_then(|data| {
                vvorkflow_engine::input_trace::mark("engine", &data);
                let session = engine.sessions().get(&write.session)?;
                session.write(&data)?;
                // The client that types answers the queries.
                session.note_active(attached.client);
                Ok(())
            })
            .map(|()| Response::Done(Done {})),
        SessionWork::Clear(clear) => engine
            .sessions()
            .get(&clear.session)
            .and_then(|session| {
                session.clear()?;
                session.note_active(attached.client);
                Ok(())
            })
            .map(|()| Response::Done(Done {})),
        SessionWork::Resize(resize) => engine
            .sessions()
            .get(&resize.session)
            .and_then(|session| {
                session.resize(resize.columns, resize.rows, resize.pixels)?;
                session.note_active(attached.client);
                Ok(())
            })
            .map(|()| Response::Done(Done {})),
    };
    reader.answer(id, value).await
}

/// `session.list`: the sessions of this engine, with those of the earlier
/// engines when the connection routes to them.
async fn list_sessions(reader: &mut Reader<'_>, id: u64, list: ListSessions) -> Handled {
    let live = local_sessions(reader, list);
    if let Some(routing) = &reader.routing {
        if !routing.list(id, live) {
            close(reader.send, CloseCode::Policy, "Too many open requests.").await;
            return Handled::Close;
        }
        return Handled::Spawned;
    }
    reader.answer(id, Ok(Response::Sessions(live))).await
}

/// List and watch the local sessions before the reader takes the next request.
pub(super) fn local_sessions(
    reader: &Reader<'_>,
    list: ListSessions,
) -> Vec<vvorkflow_protocol::SessionInfo> {
    let (engine, attached) = (&reader.shared.engine, reader.attached);
    // Register before returning each id. A shell that already ended belongs
    // neither in the answer nor in a new watch.
    let watch = list.watch_ends == Some(true);
    let mut live = engine.list_sessions(list);
    if watch {
        let mut watched = attached.sessions();
        live.retain(|info| {
            let Ok(session) = engine.sessions().get(&info.id) else {
                return false;
            };
            if !session.watch_end(attached.client, attached.waker()) {
                return false;
            }
            watched.insert(info.id.clone(), session);
            true
        });
    }
    live
}

/// `session.attach`: the answer, and then the screen of the session.
async fn attach(reader: &mut Reader<'_>, id: u64, target: AttachSession) -> Handled {
    let attached = reader.attached;
    let value = reader
        .shared
        .engine
        .sessions()
        .get(&target.session)
        .and_then(|session| {
            let info = session.attach_with_history(
                attached.client,
                attached.waker(),
                target.passive_output.unwrap_or(false),
                target.scrollback,
            )?;
            attached.sessions().insert(target.session, session);
            Ok(Response::Session(vvorkflow_engine::session_info(info)))
        });
    let attached_now = value.is_ok();
    let handled = reader.answer(id, value).await;
    // The screen goes after the answer: the answer is in the outbox, which
    // the writer takes first.
    if attached_now {
        attached.wake.notify_one();
    }
    handled
}
