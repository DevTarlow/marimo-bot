use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime};

const DEFAULT_SERVER_PORT: u16 = 3456;
const PORT_SCAN_LIMIT: u16 = 20;
const HEALTH_WAIT_TIMEOUT: Duration = Duration::from_secs(10);
const HEALTH_POLL_INTERVAL: Duration = Duration::from_millis(100);
const HTTP_TIMEOUT: Duration = Duration::from_millis(1500);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct HealthResponse {
    ok: bool,
    service: Option<String>,
    builtin_tool_count: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct DueRemindersResponse {
    due: Vec<serde_json::Value>,
}

pub struct ManagedServer {
    pub port: u16,
    pub base_url: String,
    child: Mutex<Option<Child>>,
}

impl ManagedServer {
    pub fn shutdown(&self) {
        let Ok(mut guard) = self.child.lock() else {
            return;
        };
        let Some(mut child) = guard.take() else {
            return;
        };
        terminate_child(&mut child);
    }
}

impl Drop for ManagedServer {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn terminate_child(child: &mut Child) {
    if let Ok(Some(_)) = child.try_wait() {
        return;
    }

    #[cfg(unix)]
    {
        let pid = child.id().to_string();
        let _ = Command::new("kill")
            .args(["-TERM", &pid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();

        let deadline = Instant::now() + Duration::from_millis(800);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(40));
        }
    }

    let _ = child.kill();
    let _ = child.wait();
}

fn is_project_root(dir: &Path) -> bool {
    dir.join("server/package.json").is_file()
        && (dir.join("server/src/index.ts").is_file() || dir.join("server/dist/index.js").is_file())
}

pub fn resolve_project_root() -> Option<PathBuf> {
    if let Some(root_env) = std::env::var_os("MARIMO_ROOT") {
        let path = PathBuf::from(root_env);
        if is_project_root(&path) {
            return Some(path);
        }
    }

    let mut starts = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        starts.push(cwd);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            starts.push(dir.to_path_buf());
        }
    }

    for start in starts {
        for ancestor in start.ancestors() {
            if is_project_root(ancestor) {
                return Some(ancestor.to_path_buf());
            }
        }
    }

    None
}

pub fn resolve_data_dir<R: Runtime>(
    app: &AppHandle<R>,
    project_root: Option<&Path>,
) -> Option<PathBuf> {
    if let Some(raw) = std::env::var_os("MARIMO_DATA_DIR") {
        let path = PathBuf::from(raw);
        if !path.as_os_str().is_empty() {
            if path.is_absolute() {
                return Some(path);
            }
            if let Ok(cwd) = std::env::current_dir() {
                return Some(cwd.join(path));
            }
            return Some(path);
        }
    }

    if let Some(root) = project_root {
        return Some(root.join("data"));
    }

    app.path().app_data_dir().ok().map(|d| d.join("data"))
}

fn preferred_port() -> u16 {
    for key in ["MARIMO_PORT", "PORT"] {
        if let Ok(val) = std::env::var(key) {
            if let Ok(port) = val.trim().parse::<u16>() {
                if port > 0 {
                    return port;
                }
            }
        }
    }
    DEFAULT_SERVER_PORT
}

fn decode_chunked_body(raw: &str) -> String {
    let mut rest = raw;
    let mut out = String::new();

    loop {
        let Some((size_line, after_size)) = rest.split_once("\r\n") else {
            break;
        };
        let hex = size_line.split(';').next().unwrap_or("").trim();
        let Ok(len) = usize::from_str_radix(hex, 16) else {
            break;
        };
        if len == 0 {
            break;
        }
        if after_size.len() < len {
            out.push_str(after_size);
            break;
        }
        out.push_str(&after_size[..len]);
        rest = after_size[len..].strip_prefix("\r\n").unwrap_or("");
    }

    out
}

fn http_get_json<T: serde::de::DeserializeOwned>(port: u16, path: &str) -> Result<T, String> {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(500))
        .map_err(|e| format!("connect failed: {e}"))?;
    let _ = stream.set_read_timeout(Some(HTTP_TIMEOUT));
    let _ = stream.set_write_timeout(Some(HTTP_TIMEOUT));

    let req = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nAccept: application/json\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write failed: {e}"))?;

    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|e| format!("read failed: {e}"))?;

    let text = String::from_utf8_lossy(&raw);
    let (headers, body) = text
        .split_once("\r\n\r\n")
        .ok_or_else(|| "malformed HTTP response".to_string())?;

    let status_line = headers.lines().next().unwrap_or("");
    if !status_line.contains(" 200 ") {
        return Err(format!("unexpected status: {status_line}"));
    }

    let is_chunked = headers
        .lines()
        .any(|l| l.to_ascii_lowercase().contains("transfer-encoding: chunked"));
    let payload = if is_chunked {
        decode_chunked_body(body)
    } else {
        body.to_string()
    };

    serde_json::from_str::<T>(&payload).map_err(|e| format!("json parse failed: {e}"))
}

fn is_marimo_server_healthy(port: u16) -> bool {
    let Ok(health) = http_get_json::<HealthResponse>(port, "/api/health") else {
        return false;
    };
    health.ok
        && (health.service.as_deref() == Some("marimo-bot") || health.builtin_tool_count.is_some())
}

pub fn fetch_due_reminder_count(port: u16) -> Result<usize, String> {
    let resp = http_get_json::<DueRemindersResponse>(port, "/api/reminders/due?peek=1")?;
    Ok(resp.due.len())
}

fn pick_available_port(preferred: u16) -> Result<u16, String> {
    for offset in 0..=PORT_SCAN_LIMIT {
        let Some(candidate) = preferred.checked_add(offset) else {
            break;
        };
        if let Ok(listener) = TcpListener::bind(("127.0.0.1", candidate)) {
            drop(listener);
            return Ok(candidate);
        }
    }

    let listener = TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("failed to bind fallback port: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("failed to inspect local port: {e}"))?
        .port();
    drop(listener);
    Ok(port)
}

fn resolve_node_binary() -> PathBuf {
    if let Some(custom) = std::env::var_os("MARIMO_NODE_BIN") {
        let path = PathBuf::from(custom);
        if !path.as_os_str().is_empty() {
            return path;
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
            if candidate.is_file() {
                return candidate;
            }
        }
    }

    for candidate in ["/usr/local/bin/node", "/usr/bin/node"] {
        let path = PathBuf::from(candidate);
        if path.is_file() {
            return path;
        }
    }

    PathBuf::from("node")
}

struct ServerLaunchSpec {
    cwd: PathBuf,
    args: Vec<String>,
}

fn resolve_launch_spec<R: Runtime>(
    app: &AppHandle<R>,
    project_root: Option<&Path>,
) -> Result<ServerLaunchSpec, String> {
    if let Some(root) = project_root {
        let dev_entry = root.join("server/src/index.ts");
        let dist_entry = root.join("server/dist/index.js");
        let has_tsx = root.join("node_modules/tsx").exists();

        if tauri::is_dev() && dev_entry.is_file() && has_tsx {
            return Ok(ServerLaunchSpec {
                cwd: root.to_path_buf(),
                args: vec![
                    "--import".to_string(),
                    "tsx".to_string(),
                    dev_entry.to_string_lossy().into_owned(),
                ],
            });
        }

        if dist_entry.is_file() {
            return Ok(ServerLaunchSpec {
                cwd: root.to_path_buf(),
                args: vec![dist_entry.to_string_lossy().into_owned()],
            });
        }

        if dev_entry.is_file() && has_tsx {
            return Ok(ServerLaunchSpec {
                cwd: root.to_path_buf(),
                args: vec![
                    "--import".to_string(),
                    "tsx".to_string(),
                    dev_entry.to_string_lossy().into_owned(),
                ],
            });
        }
    }

    if let Ok(res_dir) = app.path().resource_dir() {
        let dist_entry = res_dir.join("server/dist/index.js");
        if dist_entry.is_file() {
            return Ok(ServerLaunchSpec {
                cwd: res_dir,
                args: vec![dist_entry.to_string_lossy().into_owned()],
            });
        }
    }

    Err("Could not locate server/src/index.ts or server/dist/index.js".to_string())
}

pub fn ensure_server_running<R: Runtime>(
    app: &AppHandle<R>,
    project_root: Option<&Path>,
    data_dir: Option<&Path>,
) -> ManagedServer {
    let preferred = preferred_port();

    if is_marimo_server_healthy(preferred) {
        eprintln!(
            "[marimo-desktop] Reusing existing Marimo server on http://127.0.0.1:{preferred}"
        );
        return ManagedServer {
            port: preferred,
            base_url: format!("http://127.0.0.1:{preferred}"),
            child: Mutex::new(None),
        };
    }

    let port = match pick_available_port(preferred) {
        Ok(p) => p,
        Err(err) => {
            eprintln!("[marimo-desktop] {err}; falling back to {preferred}");
            return ManagedServer {
                port: preferred,
                base_url: format!("http://127.0.0.1:{preferred}"),
                child: Mutex::new(None),
            };
        }
    };

    let spec = match resolve_launch_spec(app, project_root) {
        Ok(spec) => spec,
        Err(err) => {
            eprintln!("[marimo-desktop] {err}");
            return ManagedServer {
                port,
                base_url: format!("http://127.0.0.1:{port}"),
                child: Mutex::new(None),
            };
        }
    };

    let node_bin = resolve_node_binary();
    let mut cmd = Command::new(&node_bin);
    cmd.current_dir(&spec.cwd)
        .args(&spec.args)
        .env("HOST", "127.0.0.1")
        .env("PORT", port.to_string())
        .stdin(Stdio::null());

    if let Some(dir) = data_dir {
        cmd.env("MARIMO_DATA_DIR", dir);
    }

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            eprintln!(
                "[marimo-desktop] Failed to start server using {}: {err}",
                node_bin.display()
            );
            return ManagedServer {
                port,
                base_url: format!("http://127.0.0.1:{port}"),
                child: Mutex::new(None),
            };
        }
    };

    let deadline = Instant::now() + HEALTH_WAIT_TIMEOUT;
    while Instant::now() < deadline {
        if is_marimo_server_healthy(port) {
            eprintln!(
                "[marimo-desktop] Managed server ready at http://127.0.0.1:{port}"
            );
            return ManagedServer {
                port,
                base_url: format!("http://127.0.0.1:{port}"),
                child: Mutex::new(Some(child)),
            };
        }

        if let Ok(Some(status)) = child.try_wait() {
            eprintln!(
                "[marimo-desktop] Managed server exited early with status {status}"
            );
            return ManagedServer {
                port,
                base_url: format!("http://127.0.0.1:{port}"),
                child: Mutex::new(None),
            };
        }

        thread::sleep(HEALTH_POLL_INTERVAL);
    }

    eprintln!(
        "[marimo-desktop] Timed out waiting for server health on http://127.0.0.1:{port}"
    );
    ManagedServer {
        port,
        base_url: format!("http://127.0.0.1:{port}"),
        child: Mutex::new(Some(child)),
    }
}
