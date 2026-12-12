use laravel::config::server::Server;
use laravel::config::{self, Env};

#[config::section]
fn server(env: &Env) -> Server {
    let mut server = Server::from_env(env);

    if env.get::<String>("SERVER_HOST").is_none()
        && let Some(host) = env.get::<String>("WEBSERVER_HOST").filter(|v| !v.trim().is_empty())
    {
        server.host = host;
    }

    if env.get::<String>("SERVER_PORT").is_none()
        && let Some(port) = env.get::<u16>("WEBSERVER_PORT").filter(|&p| p > 0)
    {
        server.port = port;
    }

    server
}
