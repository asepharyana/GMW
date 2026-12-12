use chrono::{Local, TimeZone, Timelike};

/// `YYYY-MM-DD` in the local/database timezone — matches `to_char(..., 'YYYY-MM-DD')`.
pub fn local_day(epoch_millis: i64) -> String {
    match Local.timestamp_millis_opt(epoch_millis).single() {
        Some(dt) => dt.format("%Y-%m-%d").to_string(),
        None => "1970-01-01".to_string(),
    }
}

/// Hour `0..23` in the local/database timezone — matches `EXTRACT(HOUR FROM to_timestamp(...))`.
pub fn local_hour(epoch_millis: i64) -> u32 {
    match Local.timestamp_millis_opt(epoch_millis).single() {
        Some(dt) => dt.hour(),
        None => 0,
    }
}
