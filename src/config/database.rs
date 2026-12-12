use laravel::config::database::{ConnectionConfig, Database};
use laravel::config::{self, Env};

#[config::section]
fn database(env: &Env) -> Database {
    let mut database = Database::from_env(env);

    let url = env
        .get::<String>("DATABASE_URL")
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| {
            let host = env
                .get::<String>("POSTGRES_HOST")
                .unwrap_or_else(|| "localhost".to_string());
            let port = env.get::<String>("POSTGRES_PORT").unwrap_or_else(|| "5432".to_string());
            let user = env
                .get::<String>("POSTGRES_USER")
                .unwrap_or_else(|| "postgres".to_string());
            let password = env.get::<String>("POSTGRES_PASSWORD").unwrap_or_default();
            let db = env
                .get::<String>("POSTGRES_DB")
                .unwrap_or_else(|| "discord_bot".to_string());
            if password.is_empty() {
                format!("postgres://{user}@{host}:{port}/{db}")
            } else {
                format!("postgres://{user}:{password}@{host}:{port}/{db}")
            }
        });

    let max_connections = env.get::<u32>("POSTGRES_POOL_MAX").filter(|&v| v > 0).unwrap_or(10);

    database.add_connection("postgres", ConnectionConfig::new(url).max_connections(max_connections));

    database
}
