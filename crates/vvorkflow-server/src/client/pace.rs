//! Estimate the rate from recent answers and an independent round trip.
//! A delayed answer can temporarily limit the next part. It takes several
//! consecutive delays to replace the baseline with new measurements.

use std::collections::VecDeque;
use std::time::Duration;
use tokio::time::Instant;
use vvorkflow_protocol::{
    EngineError, Hello, MAX_RANGE, PROTOCOL_VERSION, Permission, Request, Welcome,
};

use super::{ANSWER, stopped};

pub(super) const FIRST: u32 = 8 * 1024;
const TYPING_MS: f64 = 12.0;
const QUIET_MS: f64 = 94.0;
const WINDOW: usize = 16;
const LATE: usize = 6;

/// Measure the delay separately from the payload, on the same connection.
pub(super) async fn probe<F: Future<Output = Result<Welcome, EngineError>>>(
    hello: impl Fn(Request) -> F,
) -> Result<(Duration, Option<Vec<Permission>>), EngineError> {
    let mut shortest = Duration::MAX;
    let mut permissions = None;
    for _ in 0..3 {
        let start = Instant::now();
        let answer = hello(Request::Hello(Hello {
            protocol: PROTOCOL_VERSION,
        }));
        let welcome = tokio::time::timeout(ANSWER, answer)
            .await
            .map_err(|_| stopped())??;
        if welcome.protocol != PROTOCOL_VERSION {
            return Err(EngineError::failed("The transfer protocol changed."));
        }
        permissions = welcome.permissions;
        shortest = shortest.min(start.elapsed());
    }
    Ok((shortest, permissions))
}

#[derive(Default)]
pub(super) struct Pace {
    base: Option<Duration>,
    // Encoded bytes per millisecond, so all estimates include Base64.
    rates: VecDeque<f64>,
    rate: f64,
    ceiling: f64,
    growth: u32,
    late: usize,
}

impl Pace {
    pub(super) fn needs_probe(&self) -> bool {
        self.base.is_none() || self.late >= LATE
    }

    pub(super) fn calibrate(&mut self, shortest: Duration) {
        self.base = Some(shortest);
        self.late = 0;
        // These samples used a different delay. The first new sample
        // replaces their rate. Keep the current limit for the next part.
        self.rates.clear();
    }

    pub(super) fn budget(&self, active: bool) -> u32 {
        let millis = if active { TYPING_MS } else { QUIET_MS };
        let rate = self.rate.min(self.ceiling);
        ((rate * millis * 0.75) as u32).min(self.growth).max(FIRST)
    }

    pub(super) fn measure(&mut self, encoded: usize, elapsed: Duration) {
        if encoded < FIRST as usize {
            return;
        }
        let Some(base) = self.base else { return };
        let bytes = encoded as f64;
        let ms = elapsed.saturating_sub(base).as_secs_f64() * 1000.0;
        if elapsed < base {
            // A shorter route can make a transfer faster than a prior probe.
            self.late = LATE;
        } else if self.rate > 0.0 && ms > bytes / self.rate + TYPING_MS {
            self.late += 1;
        } else {
            self.late = 0;
        }

        // The second fastest of a short window discounts both delayed
        // answers and a single optimistic one. On a true slowdown, limit
        // the very next part using the latest time with two input budgets
        // of slack. This limit does not compound on the following samples.
        if self.rates.len() == WINDOW {
            self.rates.pop_front();
        }
        self.rates.push_back(bytes / ms.max(1.0));
        let (mut best, mut second) = (0.0_f64, 0.0_f64);
        for &rate in &self.rates {
            second = second.max(rate.min(best));
            best = best.max(rate);
        }
        self.rate = if self.rates.len() == 1 { best } else { second };
        self.ceiling = bytes / (ms - 2.0 * TYPING_MS).max(1.0);
        // At most four times the last payload (3/4 of the Base64 size).
        self.growth = (encoded * 3).min(MAX_RANGE as usize) as u32;
    }
}

#[cfg(test)]
mod tests;
