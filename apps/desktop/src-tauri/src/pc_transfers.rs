//! A file copy belongs to one confirmation sheet. A late cancellation from
//! an earlier sheet must leave its successor alone.
use std::sync::Mutex;
use tokio::sync::oneshot;
use vvorkflow_protocol::EngineError;

#[derive(Default)]
pub(crate) struct Transfers(Mutex<Option<(String, oneshot::Sender<()>)>>);

impl Transfers {
    fn start(&self, attempt: String) -> oneshot::Receiver<()> {
        let (cancel, receiver) = oneshot::channel();
        // A new sheet replaces any download of a dismissed sheet.
        *self.0.lock().unwrap() = Some((attempt, cancel));
        receiver
    }
    /// Runs `download` until it ends or its sheet closes, which gives
    /// `failedPrecondition`.
    pub(crate) async fn run<T>(
        &self,
        attempt: String,
        download: impl Future<Output = Result<T, EngineError>>,
    ) -> Result<T, EngineError> {
        let cancelled = || EngineError::failed("Cancelled.");
        let cancel = self.start(attempt.clone());
        let result = tokio::select! {
            biased;
            _ = cancel => Err(cancelled()),
            copy = download => copy,
        };
        // A cancellation can arrive while the last read returns.
        if !self.stop(&attempt) {
            return Err(cancelled());
        }
        result
    }

    pub(crate) fn stop(&self, attempt: &str) -> bool {
        let mut active = self.0.lock().unwrap();
        if active.as_ref().is_some_and(|(id, _)| id == attempt) {
            active.take();
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn dismissing_a_sheet_drops_its_download_and_leaves_a_new_sheet_alone() {
        let transfers = Transfers::default();
        let (released, dropped) = oneshot::channel::<()>();
        let pending = transfers.run("first".to_owned(), async move {
            let _release = released;
            std::future::pending::<Result<(), EngineError>>().await
        });
        let replace = async {
            tokio::task::yield_now().await;
            let next = transfers
                .run("next".to_owned(), async {
                    assert!(!transfers.stop("first"));
                    Ok(42)
                })
                .await;
            assert_eq!(next, Ok(42));
        };
        let (result, ()) = tokio::join!(pending, replace);
        assert!(result.is_err());
        assert!(dropped.await.is_err());
        assert!(!transfers.stop("next"));
    }
    #[tokio::test]
    async fn cancellation_wins_even_when_the_last_read_succeeds() {
        let transfers = Transfers::default();
        let result = transfers
            .run("open".to_owned(), async {
                assert!(transfers.stop("open"));
                Ok(())
            })
            .await;
        assert!(result.is_err());
    }
}
