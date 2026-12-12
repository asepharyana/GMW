use std::sync::LazyLock;

use prometheus::{Encoder, IntCounter, IntGauge, Registry, TextEncoder};

pub static REGISTRY: LazyLock<Registry> = LazyLock::new(Registry::new);

pub static MESSAGES_CAPTURED_TOTAL: LazyLock<IntCounter> = LazyLock::new(|| {
    let c =
        IntCounter::new("bete_messages_captured_total", "Total Discord messages captured").expect("metric creation");
    REGISTRY.register(Box::new(c.clone())).ok();
    c
});

pub static QUEUE_PENDING_GAUGE: LazyLock<IntGauge> = LazyLock::new(|| {
    let g = IntGauge::new("bete_queue_pending", "Messages pending AI moderation").expect("metric creation");
    REGISTRY.register(Box::new(g.clone())).ok();
    g
});

pub static QUEUE_CLAIMED_GAUGE: LazyLock<IntGauge> = LazyLock::new(|| {
    let g = IntGauge::new("bete_queue_claimed", "Messages currently claimed by worker").expect("metric creation");
    REGISTRY.register(Box::new(g.clone())).ok();
    g
});

pub static QUEUE_RETRY_WAIT_GAUGE: LazyLock<IntGauge> = LazyLock::new(|| {
    let g = IntGauge::new("bete_queue_retry_wait", "Messages waiting for retry").expect("metric creation");
    REGISTRY.register(Box::new(g.clone())).ok();
    g
});

pub static QUEUE_DEAD_GAUGE: LazyLock<IntGauge> = LazyLock::new(|| {
    let g = IntGauge::new("bete_queue_dead", "Messages parked in dead state").expect("metric creation");
    REGISTRY.register(Box::new(g.clone())).ok();
    g
});

pub fn render_metrics() -> String {
    // Ensure lazy metrics are initialized before encoding
    let _ = &*MESSAGES_CAPTURED_TOTAL;
    let _ = &*QUEUE_PENDING_GAUGE;
    let _ = &*QUEUE_CLAIMED_GAUGE;
    let _ = &*QUEUE_RETRY_WAIT_GAUGE;
    let _ = &*QUEUE_DEAD_GAUGE;

    let encoder = TextEncoder::new();
    let metric_families = REGISTRY.gather();
    let mut buffer = Vec::new();
    if encoder.encode(&metric_families, &mut buffer).is_err() {
        return String::new();
    }
    String::from_utf8(buffer).unwrap_or_default()
}
