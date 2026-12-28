// What the tray needs to know, read cheaply every few seconds: memory, and node processes that look left behind.
// It only points at them. Stopping happens on the dashboard, where the full rules about what is safe to stop live.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use sysinfo::{Pid, Process, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

const ORPHAN_GRACE: u64 = 10 * 60;
const OLD: u64 = 24 * 3600;
pub const HEAVY: u64 = 4 * 1024 * 1024 * 1024;

const AGENTS: &[&str] = &[
    "claude-code",
    "@openai\\codex",
    "@openai/codex",
    "\\codex\\",
    "/codex/",
    "gemini-cli",
    "opencode",
    "@github\\copilot",
    "@github/copilot",
    "\\cline\\",
    "/cline/",
    "kilocode",
    "qwen-code",
];
const EDITORS: &[&str] = &[
    ".vscode",
    "vscode-server",
    "\\.cursor\\",
    "/.cursor/",
    ".windsurf",
    "jetbrains",
    "tsserver",
    "typingsinstaller",
    "languageserver",
    "language-server",
    "eslintserver",
];
const SERVICES: &[&str] = &["pm2", "god daemon", "\\forever\\", "/forever/"];
const SHELLS: &[&str] = &["sh", "bash", "zsh", "dash", "fish", "cmd", "powershell", "pwsh"];
// the script name says little for these; the folder above does
const GENERIC: &[&str] = &["cli", "index", "bin", "main", "run", "start", "server"];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Agent,
    Editor,
    Service,
    Mcp,
    Other,
}

#[derive(Clone, Debug)]
pub struct Flagged {
    pub pid: u32,
    pub label: String,
    pub memory: u64,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Level {
    Calm,
    Attention,
    Trouble,
}

#[derive(Clone, Debug, Default)]
pub struct Status {
    pub total: u64,
    pub available: u64,
    pub node_count: usize,
    pub node_memory: u64,
    pub flagged: Vec<Flagged>,
    // a single node process tree over 4 GB
    pub heavy: Vec<Flagged>,
}

impl Status {
    pub fn low_memory(&self) -> bool {
        self.total > 0 && self.available * 100 / self.total < 8
    }

    pub fn level(&self) -> Level {
        if self.low_memory() || !self.heavy.is_empty() {
            Level::Trouble
        } else if !self.flagged.is_empty() {
            Level::Attention
        } else {
            Level::Calm
        }
    }
}

fn stem(name: &str) -> String {
    let lower = name.to_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

fn is_node(p: &Process) -> bool {
    matches!(stem(&p.name().to_string_lossy()).as_str(), "node" | "bun" | "deno")
}

fn is_shell(p: &Process) -> bool {
    SHELLS.contains(&stem(&p.name().to_string_lossy()).as_str())
}

fn command(p: &Process) -> String {
    p.cmd()
        .iter()
        .map(|a| a.to_string_lossy())
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn classify(cmd: &str) -> Kind {
    let c = cmd.to_lowercase();
    if AGENTS.iter().any(|s| c.contains(s)) {
        Kind::Agent
    } else if SERVICES.iter().any(|s| c.contains(s)) {
        Kind::Service
    } else if EDITORS.iter().any(|s| c.contains(s)) {
        Kind::Editor
    } else if c.contains("mcp") || c.contains("modelcontextprotocol") {
        Kind::Mcp
    } else {
        Kind::Other
    }
}

// "node C:\shop\node_modules\next\dist\bin\next dev" → "next dev (shop)"
pub fn label(args: &[String]) -> String {
    let mut rest = args.iter().skip(1).skip_while(|a| a.starts_with('-'));
    let Some(script) = rest.next() else {
        return args
            .first()
            .map(|a| stem(&file_name(a)))
            .unwrap_or_else(|| "node".into());
    };
    let path = Path::new(script);
    let mut name = stem(&file_name(script));
    if let Some(ext) = name.rfind('.') {
        name.truncate(ext);
    }
    if GENERIC.contains(&name.as_str()) || name.is_empty() {
        // vite/bin/vite.js is fine, but next/dist/bin/next and some-tool/cli.js need the package name
        if let Some(pkg) = package_of(script) {
            name = pkg;
        } else if let Some(parent) = path.parent().and_then(|p| p.file_name()) {
            name = parent.to_string_lossy().to_string();
        }
    }
    let mut out = name;
    if let Some(sub) = rest.next() {
        if !sub.starts_with('-') && sub.len() <= 12 && sub.chars().all(|c| c.is_ascii_alphanumeric() || c == ':') {
            out = format!("{out} {sub}");
        }
    }
    match project_of(script) {
        Some(project) => format!("{out} ({project})"),
        None => out,
    }
}

fn file_name(p: &str) -> String {
    p.rsplit(['\\', '/']).next().unwrap_or(p).to_string()
}

fn parts(p: &str) -> Vec<&str> {
    p.split(['\\', '/']).filter(|s| !s.is_empty()).collect()
}

fn package_of(script: &str) -> Option<String> {
    let parts = parts(script);
    let at = parts.iter().rposition(|s| s.eq_ignore_ascii_case("node_modules"))?;
    let first = parts.get(at + 1)?;
    if first.starts_with('@') {
        parts.get(at + 2).map(|s| s.to_string())
    } else {
        Some(first.to_string())
    }
}

fn project_of(script: &str) -> Option<String> {
    let parts = parts(script);
    let at = parts.iter().position(|s| s.eq_ignore_ascii_case("node_modules"))?;
    // a global install or npx cache is not a project
    if parts[..at]
        .iter()
        .any(|s| s.eq_ignore_ascii_case("_npx") || s.eq_ignore_ascii_case("npm-cache"))
    {
        return None;
    }
    let name = parts.get(at.checked_sub(1)?)?;
    let lower = name.to_lowercase();
    if lower == "_npx" || lower == "npm" || lower.starts_with("node-v") || lower.ends_with(".bin") {
        return None;
    }
    Some(name.to_string())
}

pub struct Watcher {
    sys: System,
}

impl Watcher {
    pub fn new() -> Self {
        Self { sys: System::new() }
    }

    pub fn sample(&mut self) -> Status {
        self.sys.refresh_memory();
        // names, parents, start times and memory come with every refresh; the command line only once per process
        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_memory()
                .with_cmd(UpdateKind::OnlyIfNotSet),
        );
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let procs = self.sys.processes();

        let parent = |p: &Process| -> Option<&Process> {
            let parent = procs.get(&p.parent()?)?;
            // a pid reused by something newer is not the parent
            (parent.start_time() <= p.start_time()).then_some(parent)
        };

        let mut children: HashMap<Pid, Vec<Pid>> = HashMap::new();
        for (pid, p) in procs {
            if let Some(par) = parent(p) {
                children.entry(par.pid()).or_default().push(*pid);
            }
        }
        let tree_memory = |root: Pid| -> u64 {
            let mut seen = HashSet::new();
            let mut stack = vec![root];
            let mut sum = 0;
            while let Some(pid) = stack.pop() {
                if !seen.insert(pid) {
                    continue;
                }
                if let Some(p) = procs.get(&pid) {
                    sum += p.memory();
                }
                stack.extend(children.get(&pid).into_iter().flatten());
            }
            sum
        };

        let mut status = Status {
            total: self.sys.total_memory(),
            available: self.sys.available_memory(),
            ..Default::default()
        };

        for p in procs.values().filter(|p| is_node(p)) {
            status.node_count += 1;
            status.node_memory += p.memory();
            let cmd = command(p);
            let kind = classify(&cmd);

            // part of a bigger node process (through shells), unless that one is an agent or editor: what they start stands alone
            let mut up = parent(p);
            let mut hops = 0;
            let mut owned = false;
            while let Some(cur) = up {
                if hops >= 6 {
                    break;
                }
                if is_node(cur) {
                    owned = !matches!(classify(&command(cur)), Kind::Agent | Kind::Editor | Kind::Service);
                    break;
                }
                if !is_shell(cur) {
                    break;
                }
                up = parent(cur);
                hops += 1;
            }
            if owned || p.pid().as_u32() == std::process::id() {
                continue;
            }

            let args: Vec<String> = p.cmd().iter().map(|a| a.to_string_lossy().to_string()).collect();
            let memory = tree_memory(p.pid());
            let entry = || Flagged {
                pid: p.pid().as_u32(),
                label: label(&args),
                memory,
            };
            if memory >= HEAVY && !matches!(kind, Kind::Agent | Kind::Service) {
                status.heavy.push(entry());
            }
            if matches!(kind, Kind::Agent | Kind::Service) {
                continue;
            }
            let age = now.saturating_sub(p.start_time());
            let orphan = parent(p).is_none() && age >= ORPHAN_GRACE;
            let old = age >= OLD && !matches!(kind, Kind::Mcp | Kind::Editor);
            if orphan || old {
                status.flagged.push(entry());
            }
        }
        status.flagged.sort_by_key(|f| std::cmp::Reverse(f.memory));
        status
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn labels_say_what_and_where() {
        assert_eq!(
            label(&s(&["node.exe", r"C:\shop\node_modules\next\dist\bin\next", "dev"])),
            "next dev (shop)"
        );
        assert_eq!(
            label(&s(&["node", "/home/a/blog/node_modules/vite/bin/vite.js"])),
            "vite (blog)"
        );
        assert_eq!(
            label(&s(&[
                "node",
                r"C:\Users\a\AppData\Local\npm-cache\_npx\1\node_modules\@scope\tool\cli.js"
            ])),
            "tool"
        );
        assert_eq!(label(&s(&["node", "--inspect", "server.js"])), "server");
        assert_eq!(label(&s(&["node.exe"])), "node");
    }

    #[test]
    fn agents_and_editors_are_told_apart() {
        assert_eq!(
            classify(r"node C:\npm\node_modules\@anthropic-ai\claude-code\cli.js"),
            Kind::Agent
        );
        assert_eq!(classify("node /x/.vscode/extensions/y/server.js"), Kind::Editor);
        assert_eq!(classify("node /x/node_modules/pm2/lib/Daemon.js"), Kind::Service);
        assert_eq!(
            classify("node /x/node_modules/@modelcontextprotocol/server-github/dist/index.js"),
            Kind::Mcp
        );
        assert_eq!(classify("node next dev"), Kind::Other);
    }

    #[test]
    fn level_follows_the_worst_thing() {
        let mut st = Status {
            total: 100,
            available: 50,
            ..Default::default()
        };
        assert_eq!(st.level(), Level::Calm);
        st.flagged.push(Flagged {
            pid: 1,
            label: "vite".into(),
            memory: 1,
        });
        assert_eq!(st.level(), Level::Attention);
        st.available = 5;
        assert_eq!(st.level(), Level::Trouble);
    }
}
