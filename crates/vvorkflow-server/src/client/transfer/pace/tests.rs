//! A virtual link. Include each calibration round trip in the elapsed time.
//! No assertion here depends on the wall clock or scheduler of a CI host.

use super::*;

#[test]
fn a_key_changes_the_next_part_even_when_the_last_one_was_large() {
    let base = Duration::from_millis(50);
    let mut pace = Pace::default();
    assert!(pace.needs_probe());
    pace.calibrate(base);
    assert_eq!(pace.budget(false), FIRST);
    pace.measure(12_000, base + Duration::from_millis(12));
    assert_eq!(pace.budget(false), 36_000);
    pace.measure(48_000, base + Duration::from_millis(48));
    let quiet = pace.budget(false);
    assert_eq!(quiet, 70_500);
    assert!(f64::from(quiet) / 0.75 / 144_000.0 >= 0.60);
    assert_eq!(pace.budget(true), 9_000);
    pace.measure(12_000, base + Duration::from_millis(25));
    assert_eq!(pace.budget(true), 9_000);
    assert!(!pace.needs_probe());
    pace.measure(12_000, base + Duration::from_millis(180));
    assert_eq!(pace.budget(true), FIRST);
    assert!(pace.budget(false) < quiet / 2);
}

#[test]
fn a_few_delays_keep_the_estimate_but_a_lasting_delay_needs_new_probes() {
    let mut pace = Pace::default();
    let base = Duration::from_millis(50);
    pace.calibrate(base);
    for _ in 0..WINDOW {
        pace.measure(120_000, base + Duration::from_millis(12));
    }
    let previous = pace.budget(true);
    for _ in 1..LATE {
        pace.measure(120_000, base + Duration::from_millis(32));
        assert_eq!(pace.budget(true), previous);
        assert!(!pace.needs_probe());
    }
    pace.measure(120_000, base + Duration::from_millis(32));
    assert!(pace.needs_probe());
    pace.calibrate(base + Duration::from_millis(20));
    pace.measure(120_000, base + Duration::from_millis(32));
    assert!(!pace.needs_probe());
    assert_eq!(pace.budget(true), previous);
}

#[test]
fn a_fast_link_grows_to_the_range_limit_and_an_empty_file_is_no_sample() {
    let mut pace = Pace::default();
    let base = Duration::from_millis(50);
    pace.calibrate(base);
    for _ in 0..10 {
        let encoded = pace.budget(true).div_ceil(3) * 4;
        pace.measure(encoded as usize, base);
    }
    pace.measure(0, Duration::from_secs(5));
    assert_eq!(pace.budget(true), MAX_RANGE);
    assert_eq!(pace.budget(false), MAX_RANGE);
}

#[derive(Debug, Clone, Copy)]
enum Delay {
    Steady,
    Jitter,
    Shift,
}

fn simulate(rate: u32, delay: Delay, mut seed: u32) -> (f64, f64) {
    let mut latency = |time: f64| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        let extra = match delay {
            Delay::Jitter => 30.0 * f64::from(seed) / f64::from(u32::MAX),
            Delay::Shift if time >= 5000.0 => 30.0,
            _ => 0.0,
        };
        50.0 + extra
    };
    let mut pace = Pace::default();
    let mut elapsed = 0.0;
    let mut total = 0.0;
    let mut wire = Vec::new();
    while elapsed < 30_000.0 {
        if pace.needs_probe() {
            let mut shortest = f64::MAX;
            for _ in 0..3 {
                let probe = latency(elapsed);
                elapsed += probe;
                shortest = shortest.min(probe);
            }
            pace.calibrate(Duration::from_secs_f64(shortest / 1000.0));
        }
        let payload = pace.budget(true);
        let encoded = payload.div_ceil(3) * 4;
        let time = f64::from(encoded) / (1000.0 * f64::from(rate));
        let round_trip = latency(elapsed) + time;
        wire.push(time);
        elapsed += round_trip;
        total += f64::from(payload);
        pace.measure(
            encoded as usize,
            Duration::from_secs_f64(round_trip / 1000.0),
        );
    }
    if matches!(delay, Delay::Shift) {
        assert_eq!(pace.base, Some(Duration::from_millis(80)));
    }
    wire.sort_by(f64::total_cmp);
    (total / elapsed / 1000.0, wire[wire.len() * 95 / 100])
}

#[test]
fn typing_keeps_throughput_with_jitter_or_a_step_in_the_round_trip() {
    for delay in [Delay::Steady, Delay::Jitter, Delay::Shift] {
        for rate in [100, 10, 1] {
            let mut speeds = Vec::new();
            for seed in 0..32 {
                let (speed, p95) = simulate(rate, delay, 13 + seed * 22_347);
                if rate == 100 {
                    assert!(speed >= 5.0, "{delay:?}, seed {seed}, {speed} MB/s");
                }
                if rate == 1 && !matches!(delay, Delay::Jitter) {
                    assert!(p95 <= 13.0, "{delay:?}, {p95} ms on the wire");
                }
                speeds.push(speed);
            }
            speeds.sort_by(f64::total_cmp);
            eprintln!(
                "{rate} MB/s, {delay:?}, typing payload min/median {:.3}/{:.3} MB/s",
                speeds[0],
                speeds[speeds.len() / 2]
            );
        }
    }
}
