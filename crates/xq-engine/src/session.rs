//! 引擎子进程生命周期：stdout 行流、命令写入、探测协议。

use std::ffi::OsStr;
use std::io::{self, BufRead, BufReader, BufWriter, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::protocol::{parse_option, EngineOption, Protocol};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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
                            if tx.send(l).is_err() {
                                break;
                            }
                        }
                        Err(_) => break,
                    }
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
