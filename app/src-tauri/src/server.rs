// The dashboard is doctor-project itself (node), started the first time the window opens.
// One that's already running, say from a terminal, is used as it is and left alone on exit.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Default)]
pub struct Server {
    child: Option<Child>,
}

fn lock_file() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    Some(
        PathBuf::from(home)
            .join(".doctor-project")
            .join("dashboard")
            .join("server.json"),
    )
}

fn written_url() -> Option<String> {
    let text = std::fs::read_to_string(lock_file()?).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("url")?.as_str().map(String::from)
}

// "http://127.0.0.1:4777/<token>/" → port and path
fn split(url: &str) -> Option<(u16, String)> {
    let rest = url.strip_prefix("http://127.0.0.1:")?;
    let (port, path) = rest.split_once('/')?;
    Some((port.parse().ok()?, format!("/{path}")))
}

pub fn answers(url: &str) -> bool {
    let Some((port, path)) = split(url) else { return false };
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, Duration::from_millis(800)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
    let request = format!("GET {path}api/ping HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 12];
    stream.read_exact(&mut head).is_ok() && head.starts_with(b"HTTP/1.1 200")
}

fn command() -> Command {
    // a build from the repository runs the repository's own cli
    let local = std::env::var("DOCTOR_PROJECT_CLI").ok().or_else(|| {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../dist/cli.js");
        (cfg!(debug_assertions) && std::path::Path::new(path).exists()).then(|| path.to_string())
    });
    let mut cmd = match local {
        Some(cli) => {
            let mut c = Command::new("node");
            c.arg(cli);
            c
        }
        None if cfg!(windows) => {
            let mut c = Command::new("cmd");
            c.args(["/c", "npx", "-y", &format!("doctor-project@{VERSION}")]);
            c
        }
        None => {
            let mut c = Command::new("npx");
            c.args(["-y", &format!("doctor-project@{VERSION}")]);
            c
        }
    };
    // the same language as the tray, whatever the shell environment says
    let lang = if crate::text::is_russian() { "ru" } else { "en" };
    cmd.args(["dashboard", "--no-open", "--lang", lang])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

impl Server {
    // the dashboard's address, starting it if nothing answers
    pub fn ensure(&mut self) -> Result<String, String> {
        if let Some(url) = written_url().filter(|u| answers(u)) {
            return Ok(url);
        }
        if let Some(child) = self.child.as_mut() {
            if child.try_wait().ok().flatten().is_none() {
                return self.wait_for_url(Duration::from_secs(30));
            }
        }
        let child = command().spawn().map_err(|e| format!("node: {e}"))?;
        self.child = Some(child);
        // the first npx run downloads the package
        self.wait_for_url(Duration::from_secs(120))
    }

    fn wait_for_url(&mut self, limit: Duration) -> Result<String, String> {
        let start = Instant::now();
        while start.elapsed() < limit {
            if let Some(url) = written_url().filter(|u| answers(u)) {
                return Ok(url);
            }
            if let Some(Ok(Some(code))) = self.child.as_mut().map(|c| c.try_wait()) {
                self.child = None;
                return Err(format!("doctor-project exited ({code})"));
            }
            std::thread::sleep(Duration::from_millis(300));
        }
        Err("doctor-project did not start in time".into())
    }

    // only what this app started, with everything it started
    pub fn shutdown(&mut self) {
        let Some(mut child) = self.child.take() else { return };
        #[cfg(windows)]
        {
            let _ = Command::new("taskkill")
                .args(["/PID", &child.id().to_string(), "/T", "/F"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_port_and_path() {
        assert_eq!(split("http://127.0.0.1:4777/abc/"), Some((4777, "/abc/".into())));
        assert_eq!(split("http://evil.example:4777/abc/"), None);
    }
}
