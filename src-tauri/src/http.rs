// One shared HTTP client for the whole app. reqwest::Client holds a connection pool: sharing it means
// connections to Twitch / Kick / 7TV / GQL stay open and are reused (no new TCP + TLS handshake per call, no
// rebuilding TLS config and root certificates per call). Cloning is cheap (it's reference-counted).
// Responses are requested compressed (gzip / brotli, see Cargo.toml features) and decompressed
// transparently. Media paths (stream_relay.rs) use their own clients with decompression OFF, so video bytes
// and their Content-Length pass through untouched.

use std::sync::OnceLock;

static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

pub fn client() -> reqwest::Client {
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .pool_idle_timeout(std::time::Duration::from_secs(90))
                // a request that never answers (a half-dead connection after sleep, a stalled server) would
                // otherwise wait forever, and whatever awaits it with it: the points check, chat commands,
                // EventSub setup. a call that needs longer (the dependency download) sets its own .timeout()
                .connect_timeout(std::time::Duration::from_secs(10))
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .unwrap_or_else(|_| reqwest::Client::new())
        })
        .clone()
}

// ---- the connections that stay open (chat, points, mod events, 7TV) ----

pub type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

// with a limit: a connection that dies half way through being made would be waited for forever
pub async fn ws_connect(url: &str) -> Result<Ws, String> { ws_connect_within(url, std::time::Duration::from_secs(15)).await }

async fn ws_connect_within(url: &str, limit: std::time::Duration) -> Result<Ws, String> {
    match tokio::time::timeout(limit, tokio_tungstenite::connect_async(url)).await {
        Ok(Ok((ws, _))) => Ok(ws),
        Ok(Err(e)) => Err(e.to_string()),
        Err(_) => Err("no answer".into()),
    }
}

// when the internet drops, an open connection isn't told: it just goes quiet. so after `ask` seconds of quiet it's
// asked for a sign of life, and after `dead` seconds it counts as gone. a busy one is never asked
pub struct Quiet { since: std::time::Instant, ask: u64, dead: u64, soon: bool }
#[derive(Debug, PartialEq)]
pub enum QuietNow { Fine, Ask, Dead }
impl Quiet {
    pub fn new(ask: u64, dead: u64) -> Self { Quiet { since: std::time::Instant::now(), ask, dead, soon: false } }
    pub fn heard(&mut self) { self.since = std::time::Instant::now(); self.soon = false; }
    // just asked, after something that may well have ended it (a phone waking up): it gets a few seconds to answer
    pub fn answer_soon(&mut self) { self.since = std::time::Instant::now(); self.soon = true; }
    pub fn now(&self) -> QuietNow { self.at(self.since.elapsed().as_secs()) }
    fn at(&self, secs: u64) -> QuietNow {
        if secs >= if self.soon { 5 } else { self.dead } { QuietNow::Dead } else if secs >= self.ask { QuietNow::Ask } else { QuietNow::Fine }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn quiet_connections() {
        let q = Quiet::new(15, 35);
        assert_eq!([0, 14, 15, 34, 35, 9999].map(|s| q.at(s)), [QuietNow::Fine, QuietNow::Fine, QuietNow::Ask, QuietNow::Ask, QuietNow::Dead, QuietNow::Dead]);
        let mut q = q;
        q.answer_soon();
        assert_eq!([0, 4, 5].map(|s| q.at(s)), [QuietNow::Fine, QuietNow::Fine, QuietNow::Dead]);
        q.heard();
        assert_eq!(q.at(5), QuietNow::Fine);
    }
    // a server that takes the connection and then says nothing
    #[tokio::test]
    async fn gives_up_on_a_connection_that_never_answers() {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("ws://{}", l.local_addr().unwrap());
        assert_eq!(ws_connect_within(&url, std::time::Duration::from_millis(200)).await.err().as_deref(), Some("no answer"));
    }
}
