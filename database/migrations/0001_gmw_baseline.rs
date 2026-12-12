use laravel::db::{self, Transaction};

const MIGRATIONS_SQL: &[&str] = &[
    include_str!("../sql/0000_baseline.sql"),
    include_str!("../sql/0002_deleted_messages_leave_the_queue.sql"),
    include_str!("../sql/0003_deleted_messages_never_queued.sql"),
    include_str!("../sql/0004_nickname_analysis_cache.sql"),
    include_str!("../sql/0006_user_daily_summaries.sql"),
    include_str!("../sql/0007_verdicts_cursor_and_queue_indexes.sql"),
    include_str!("../sql/0008_verdict_auto_delete_attempts.sql"),
];

pub async fn migrate(tx: &mut Transaction<'_>) -> laravel::Result<()> {
    let exists: Option<String> = db::query!("SELECT to_regclass('public.messages')::text")
        .scalar()
        .await?
        .flatten();

    if exists.is_some() {
        return Ok(());
    }

    for sql in MIGRATIONS_SQL {
        tx.query(*sql).unprepared().await?;
    }

    Ok(())
}
