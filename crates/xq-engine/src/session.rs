//! 引擎子进程生命周期：stdout 行流、命令写入、探测协议。

use std::ffi::OsStr;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::sync::OnceLock;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::protocol::{parse_option, EngineOption, Protocol};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 引擎通信日志是否开启：`npm run tauri dev` / debug 构建默认打到终端，
/// release 默认静默；环境变量 `RCHESS_ENGINE_LOG=1`（或 `0`）可强制开关。
fn engine_log() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| match std::env::var("RCHESS_ENGINE_LOG") {
        Ok(v) => {
            let v = v.trim();
            !(v == "0" || v.eq_ignore_ascii_case("off") || v.eq_ignore_ascii_case("false"))
        }
        Err(_) => cfg!(debug_assertions),
    })
}

// 终端高亮的 ANSI 片段：改颜色只动这里。
const RESET: &str = "\x1b[0m";
const COL_CMD: &str = "\x1b[36m"; // 发给引擎的命令：青
const COL_INFO: &str = "\x1b[2m"; // 刷屏的 info：压暗
const COL_MOVE: &str = "\x1b[1;32m"; // bestmove：亮绿加粗
const COL_READY: &str = "\x1b[32m"; // uciok / readyok：绿
const COL_HANDSHAKE: &str = "\x1b[34m"; // id / option：蓝
const COL_OTHER: &str = "\x1b[37m"; // 其余：浅灰
const COL_NOTE: &str = "\x1b[33m"; // spawn / 关闭等提示：黄

/// 是否上色：dev（debug）默认开；`RCHESS_ENGINE_LOG_COLOR=0` 或标准 `NO_COLOR` 关掉，
/// `=1` 强制开（release 里重定向到文件也能保留颜色）。
/// 之所以不靠「stderr 是不是 TTY」判断：tauri dev 会把 app 输出接管转发一层，
/// 终端明明支持颜色，进程侧却可能探测不到 TTY。
fn engine_color() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| {
        if std::env::var_os("NO_COLOR").is_some_and(|v| !v.is_empty()) {
            return false;
        }
        match std::env::var("RCHESS_ENGINE_LOG_COLOR") {
            Ok(v) => {
                let v = v.trim();
                !(v == "0" || v.eq_ignore_ascii_case("off") || v.eq_ignore_ascii_case("false"))
            }
            Err(_) => cfg!(debug_assertions),
        }
    })
}

fn paint(color: &str, text: std::fmt::Arguments<'_>) {
    if engine_color() {
        eprintln!("{color}[engine] {text}{RESET}");
    } else {
        eprintln!("[engine] {text}");
    }
}

/// 按行内容挑颜色：命令与引擎回包分色，重点行（bestmove / 握手完成）提亮。
fn engine_log_line(dir: char, line: &str) {
    if !engine_log() {
        return;
    }
    let color = if dir == '>' {
        COL_CMD
    } else if line.starts_with("info ") {
        COL_INFO
    } else if line.starts_with("bestmove") {
        COL_MOVE
    } else if line.starts_with("uciok") || line.starts_with("ucciok") || line.starts_with("readyok") {
        COL_READY
    } else if line.starts_with("id ") || line.starts_with("option ") {
        COL_HANDSHAKE
    } else {
        COL_OTHER
    };
    paint(color, format_args!("{dir} {line}"));
}

/// spawn / 退出这类旁注，统一用提示色。
fn engine_note(text: &str) {
    if engine_log() {
        paint(COL_NOTE, format_args!("{text}"));
    }
}

/// 给上层（tauri dev 启动时）用来提示「引擎日志已开」，避免怀疑日志没生效。
pub fn engine_log_enabled() -> bool {
    engine_log()
}

pub struct EngineSession {
    child: Child,
    stdin: BufWriter<ChildStdin>,
    reader: Option<JoinHandle<()>>,
}

impl EngineSession {
    /// 启动引擎进程。工作目录为程序所在目录（与 Java 版一致），stdout 行经 channel 返回。
    pub fn start(program: &OsStr, args: &[&OsStr]) -> io::Result<(EngineSession, Receiver<String>)> {
        let mut command = Command::new(program);
        command.args(args);
        if let Some(dir) = Path::new(program).parent() {
            if !dir.as_os_str().is_empty() {
                command.current_dir(dir);
            }
        }
        if engine_log() {
            let cwd = Path::new(program)
                .parent()
                .map(|d| d.to_string_lossy().to_string())
                .unwrap_or_default();
            let cwd = if cwd.is_empty() { "." } else { cwd.as_str() };
            engine_note(&format!(
                "+ spawn {} (cwd {})",
                Path::new(program).display(),
                cwd
            ));
        }
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn()?;
        let stdin = child
            .stdin
            .take()
            .map(BufWriter::new)
            .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "engine stdin unavailable"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "engine stdout unavailable"))?;

        let (tx, rx) = channel();
        let reader = std::thread::Builder::new()
            .name("engine-stdout".into())
            .spawn(move || {
                for line in BufReader::new(stdout).lines() {
                    match line {
                        Ok(l) => {
                            engine_log_line('<', &l);
                            if tx.send(l).is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
                }
                if engine_log() {
                    engine_note("- stdout closed");
                }
            })?;

        Ok((
            EngineSession {
                child,
                stdin,
                reader: Some(reader),
            },
            rx,
        ))
    }

    pub fn send(&mut self, cmd: &str) -> io::Result<()> {
        engine_log_line('>', cmd);
        writeln!(self.stdin, "{cmd}")?;
        self.stdin.flush()
    }

    /// 引擎子进程是否仍在运行（已退出或无法探测到都视为不可用）。
    pub fn is_alive(&mut self) -> bool {
        match self.child.try_wait() {
            Ok(Some(_)) => false,
            Ok(None) => true,
            Err(_) => false,
        }
    }
}

impl Drop for EngineSession {
    fn drop(&mut self) {
        let _ = self.send("quit");
        let deadline = Instant::now() + Duration::from_millis(300);
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = self.child.kill();
                        let _ = self.child.wait();
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }
        if let Some(handle) = self.reader.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Debug, Clone)]
pub struct Probe {
    pub protocol: Protocol,
    pub options: Vec<EngineOption>,
}

/// 探测引擎协议：先 `uci` 等 1.5s，失败再 `ucci` 等 1.5s。
pub fn probe(program: &OsStr, args: &[&OsStr]) -> io::Result<Option<Probe>> {
    let (mut session, rx) = EngineSession::start(program, args)?;
    if let Some(p) = try_protocol(
        &mut session,
        &rx,
        "uci",
        Protocol::Uci,
        Duration::from_millis(1500),
    ) {
        return Ok(Some(p));
    }
    if let Some(p) = try_protocol(
        &mut session,
        &rx,
        "ucci",
        Protocol::Ucci,
        Duration::from_millis(1500),
    ) {
        return Ok(Some(p));
    }
    Ok(None)
}

fn try_protocol(
    session: &mut EngineSession,
    rx: &Receiver<String>,
    cmd: &str,
    protocol: Protocol,
    timeout: Duration,
) -> Option<Probe> {
    let _ = session.send(cmd);
    let deadline = Instant::now() + timeout;
    let mut options = Vec::new();
    loop {
        let remain = deadline.checked_duration_since(Instant::now())?;
        match rx.recv_timeout(remain) {
            Ok(line) => {
                let line = line.trim();
                if line == "uciok" || line == "ucciok" {
                    return Some(Probe { protocol, options });
                }
                if let Some(o) = parse_option(line) {
                    options.push(o);
                }
            }
            Err(RecvTimeoutError::Timeout) | Err(RecvTimeoutError::Disconnected) => return None,
        }
    }
}
