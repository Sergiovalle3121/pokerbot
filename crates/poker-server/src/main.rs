use std::net::SocketAddr;

use poker_server::{build_router, AppState, ServerConfig, DEFAULT_LISTEN_ADDRESS};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("poker_server=info")),
        )
        .init();

    let address: SocketAddr = std::env::var("POKERLAB_LISTEN_ADDRESS")
        .unwrap_or_else(|_| DEFAULT_LISTEN_ADDRESS.to_owned())
        .parse()?;
    if !address.ip().is_loopback() {
        return Err("POKERLAB_LISTEN_ADDRESS must use a loopback IP".into());
    }

    let config = ServerConfig::from_env();
    let static_directory = config.static_directory.clone();
    let state = AppState::open(config)?;
    let app = build_router(state, static_directory.as_deref());
    let listener = tokio::net::TcpListener::bind(address).await?;
    tracing::info!(%address, "PokerLab local server listening");
    axum::serve(listener, app).await?;
    Ok(())
}
