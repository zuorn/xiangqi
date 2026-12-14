use std::ffi::OsStr;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

use xq_engine::{parse_bestmove, parse_info, probe, EngineSession};

fn script() -> String {
    // mock 引擎随测试一起入库：任何克隆都能跑，不再依赖 gitignore 掉的 tools/ 目录
    format!("{}/tests/mock-uci.mjs", env!("CARGO_MANIFEST_DIR"))
}

fn node() -> &'static OsStr {
    OsStr::new("node")
}

fn secs(n: u64) -> Duration {
    Duration::from_secs(n)
}

fn recv_until(
    rx: &Receiver<String>,
    timeout: Duration,
    pred: impl Fn(&str) -> bool,
) -> Option<String> {
    let end = Instant::now() + timeout;
    loop {
        let remain = end.checked_duration_since(Instant::now())?;
        match rx.recv_timeout(remain) {
            Ok(line) => {
                if pred(&line) {
                    return Some(line);
                }
            }
            Err(_) => return None,
        }
    }
}

fn wait_disconnect(rx: &Receiver<String>, timeout: Duration) -> bool {
    let end = Instant::now() + timeout;
    loop {
        let remain = match end.checked_duration_since(Instant::now()) {
            Some(r) => r,
            None => return false,
        };
        match rx.recv_timeout(remain) {
            Ok(_) => continue,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return true,
            Err(_) => return false,
        }
    }
}

#[test]
fn probe_detects_uci() {
    let s = script();
    let p = probe(node(), &[OsStr::new(&s)]).unwrap().unwrap();
    assert_eq!(p.protocol.as_str(), "uci");
    let names: Vec<&str> = p.options.iter().map(|o| o.name.as_str()).collect();
    assert!(names.contains(&"MultiPV"));
    assert!(names.contains(&"Skill Level"));
    assert!(names.contains(&"Threads"));
    assert!(names.contains(&"Hash"));
}

#[test]
fn probe_detects_ucci() {
    let s = script();
    let p = probe(node(), &[OsStr::new(&s), OsStr::new("ucci")])
        .unwrap()
        .unwrap();
    assert_eq!(p.protocol.as_str(), "ucci");
    assert!(p.options.iter().any(|o| o.name == "MultiPV"));
}

#[test]
fn analysis_stream_and_stop() {
    let s = script();
    let (mut session, rx) = EngineSession::start(node(), &[OsStr::new(&s)]).unwrap();
    session.send("uci").unwrap();
    assert!(recv_until(&rx, secs(3), |l| l.trim() == "uciok").is_some());

    session.send("setoption name MultiPV value 2").unwrap();
    session
        .send("position fen rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1")
        .unwrap();
    session.send("go infinite").unwrap();

    let mut max_depth = 0;
    let mut saw_multipv2 = false;
    let end = Instant::now() + secs(5);
    while Instant::now() < end && max_depth < 3 {
        let remain = end.checked_duration_since(Instant::now()).unwrap();
        match rx.recv_timeout(remain) {
            Ok(line) => {
                if let Some(info) = parse_info(&line) {
                    if let Some(d) = info.depth {
                        max_depth = max_depth.max(d);
                    }
                    if info.multipv == Some(2) {
                        saw_multipv2 = true;
                    }
                }
            }
            Err(_) => break,
        }
    }
    assert!(max_depth >= 3, "expected depth >= 3, got {max_depth}");
    assert!(saw_multipv2, "expected multipv 2 lines");

    session.send("stop").unwrap();
    let line = recv_until(&rx, secs(2), |l| {
        parse_bestmove(l).map(|b| b.mv.is_some()).unwrap_or(false)
    })
    .expect("bestmove after stop");
    let bm = parse_bestmove(&line).unwrap();
    assert_eq!(bm.mv.as_deref(), Some("h2e2"));
    assert_eq!(bm.ponder.as_deref(), Some("h9g7"));
}

#[test]
fn ucci_flow() {
    let s = script();
    let (mut session, rx) =
        EngineSession::start(node(), &[OsStr::new(&s), OsStr::new("ucci")]).unwrap();
    session.send("ucci").unwrap();
    assert!(recv_until(&rx, secs(3), |l| l.trim() == "ucciok").is_some());
    session.send("isready").unwrap();
    assert!(recv_until(&rx, secs(3), |l| l.trim() == "readyok").is_some());
    session.send("go infinite").unwrap();
    let line = recv_until(&rx, secs(3), |l| parse_info(l).is_some()).expect("info line");
    let info = parse_info(&line).unwrap();
    assert!(info.score_cp.is_some());
    assert_eq!(info.pv, vec!["h2e2", "h9g7"]);
}

#[test]
fn quit_ends_process_and_stream() {
    let s = script();
    let (mut session, rx) = EngineSession::start(node(), &[OsStr::new(&s)]).unwrap();
    session.send("uci").unwrap();
    assert!(recv_until(&rx, secs(3), |l| l.trim() == "uciok").is_some());
    session.send("quit").unwrap();
    assert!(wait_disconnect(&rx, secs(2)), "stdout stream should close");
    drop(session);
}

#[test]
#[ignore = "requires local Pikafish engine"]
fn probe_pikafish() {
    let path = OsStr::new(r"C:\Users\zuorn\Downloads\pikafish\pikafish-avx2.exe");
    let p = probe(path, &[]).unwrap().expect("Pikafish should answer uci");
    assert_eq!(p.protocol.as_str(), "uci");
    assert!(p.options.iter().any(|o| o.name == "MultiPV"));
}
