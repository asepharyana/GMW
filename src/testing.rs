use laravel::Application;
use laravel::db;
use laravel::foundation::ApplicationBuilder;

/// Create a fresh application for tests, reading `.env.testing` or `.env` with the overrides below.
pub fn create() -> Application {
    configure().create()
}

pub fn configure() -> ApplicationBuilder {
    crate::configure().for_testing(env!("CARGO_MANIFEST_DIR")).with_envs([
        ("APP_ENV", "testing"),
        ("NODE_ENV", "testing"),
        ("APP_DEBUG", "true"),
        ("BROADCAST_CONNECTION", "discard"),
        ("CACHE_STORE", "memory"),
        ("FEATURE_STORE", "memory"),
        ("INERTIA_SSR", "false"),
        ("MAIL_MAILER", "log"),
        ("OTEL_SDK_DISABLED", "true"),
        ("QUEUE_CONNECTION", "sync"),
        ("SEARCH_ENGINE", "database"),
        ("SESSION_DRIVER", "memory"),
        ("SMS_SENDER", "log"),
        ("WORKFLOW_STORE", "memory"),
    ])
}

/// Apply the baseline schema to the test database, once per database.
///
/// Tests that read from the database (`/api/v1/dashboard/*`, `/api/v1/messages`,
/// `/api/v1/moderation/*`) need the schema present. CI provides a bare
/// `postgres:18` service with no migration step, so without this every such test
/// failed with `relation "messages" does not exist` — the suite was green
/// locally only because a developer's database already had the tables.
///
/// `database/sql/0000_baseline.sql` is the single squashed schema, but its
/// `CREATE TABLE` statements are *not* idempotent, so this must decide whether
/// to apply it. Two things make that decision safe under `cargo test`'s
/// parallelism, where each test binary is a separate process and an in-process
/// mutex would not help:
///
/// 1. A Postgres advisory lock serialises the check-and-apply across processes.
/// 2. The presence check runs under that lock, so a second process cannot read
///    "missing" and then race the first process's DDL.
pub async fn ensure_schema() {
    let connection = db::default_connection().expect("a default database connection must be configured");

    // 0x676d77 = "gmw"; an arbitrary constant that only this helper uses.
    connection
        .query(db::AssertSqlSafe("SELECT pg_advisory_lock(6774647)"))
        .unprepared()
        .await
        .expect("schema advisory lock must be acquired");

    let result: Result<(), laravel::Error> = async {
        let present = db::query!("SELECT to_regclass('public.messages') IS NOT NULL AS present")
            .select_one()
            .await?
            .and_then(|row| row.try_get::<bool>("present").ok())
            .unwrap_or(false);

        if !present {
            let baseline = include_str!("../database/sql/0000_baseline.sql");
            // `unprepared` is required: the baseline is many statements separated
            // by semicolons, and a prepared statement would only run the first one.
            connection.query(db::AssertSqlSafe(baseline)).unprepared().await?;
        }

        // A database created by an earlier baseline lacks the columns added by
        // later migrations, and the presence check above would skip them for ever.
        // Every statement here is idempotent (`IF NOT EXISTS` / `OR REPLACE`), so
        // applying them unconditionally keeps a reused test database current.
        for migration in [
            include_str!("../database/sql/0008_verdict_auto_delete_attempts.sql"),
            include_str!("../database/sql/0009_moderation_actions_created_index.sql"),
            include_str!("../database/sql/0010_message_edits_cascade.sql"),
            include_str!("../database/sql/0011_reclaim_counts_attempts.sql"),
            include_str!("../database/sql/0012_verdict_reasoning_chain.sql"),
        ] {
            connection.query(db::AssertSqlSafe(migration)).unprepared().await?;
        }
        Ok(())
    }
    .await;

    connection
        .query(db::AssertSqlSafe("SELECT pg_advisory_unlock(6774647)"))
        .unprepared()
        .await
        .expect("schema advisory lock must be released");

    result.expect("baseline schema must apply to the test database");
}

/// Create an application whose database has the baseline schema applied.
///
/// The database manager is only available inside the application scope, so the
/// schema is applied within `Application::scope` before the app is returned to
/// the test body.
pub async fn create_with_schema() -> Application {
    let app = create();
    app.scope(async || {
        ensure_schema().await;
    })
    .await;
    app
}
