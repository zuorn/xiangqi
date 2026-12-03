use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use xq_core::{fen_to_board, step_for_board, translate_pv, Grid};
use xq_engine::{parse_bestmove, parse_info, probe, EngineSession};

use crate::books::{load_settings as load_book_settings, rule_of as book_rule_of, BookManager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineConfig {
    pub name: String,
    pub path: String,
    pub protocol: String,
    pub options: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSettings {
    pub engines: Vec<EngineConfig>,
    pub selected: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoPayload {
    pub depth: Option<u32>,
    pub seldepth: Option<u32>,
    pub multipv: Option<u32>,
    pub score_cp: Option<i32>,
    pub score_mate: Option<i32>,
    pub nodes: Option<u64>,
    pub nps: Option<u64>,
    pub hashfull: Option<u32>,
    pub time_ms: Option<u64>,
    pub pv: Vec<String>,
    pub cn: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BestMovePayload {
    pub mv: Option<String>,
    pub ponder: Option<String>,
}

struct Running {
    name: String,
    session: EngineSession,
}

pub struct EngineManager {
    running: Mutex<Option<Running>>,
    grid: Arc<Mutex<Option<Grid>>>,
    searching: Arc<AtomicBool>,
    suppress_bestmove: Arc<AtomicBool>,
    search_gen: Arc<AtomicU64>,
    /// 正在等上一条搜索收尾（stop 之后、bestmove 之前的 info 属于旧局面，直接丢弃）
    draining: Arc<AtomicBool>,
}

impl EngineManager {
    pub fn new() -> Self {
        Self {
            running: Mutex::new(None),
            grid: Arc::new(Mutex::new(None)),
            searching: Arc::new(AtomicBool::new(false)),
            suppress_bestmove: Arc::new(AtomicBool::new(false)),
            search_gen: Arc::new(AtomicU64::new(0)),
            draining: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn shutdown(&self) {
        let running = self.running.lock().unwrap().take();
        self.searching.store(false, Ordering::SeqCst);
        self.suppress_bestmove.store(false, Ordering::SeqCst);
        self.search_gen.fetch_add(1, Ordering::SeqCst);
        drop(running);
    }
}

/// Java 的 Random.nextInt(start, end) 在 start == end 时会抛异常，这里退化为固定延迟。
fn book_delay(start: u64, end: u64) -> u64 {
    if end <= start {
        return start;
    }
    let seed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9E37_79B9_7F4A_7C15);
    let r = seed
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    start + (r >> 33) % (end - start)
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "save_failed".to_string())?;
    Ok(dir.join("engines.json"))
}

fn load_settings(app: &AppHandle) -> EngineSettings {
    settings_path(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, s: &EngineSettings) -> Result<(), String> {
    let path = settings_path(app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|_| "save_failed".to_string())?;
    }
    let json = serde_json::to_string_pretty(s).map_err(|_| "save_failed".to_string())?;
    fs::write(path, json).map_err(|_| "save_failed".to_string())
}

fn unique_name(base: &str, engines: &[EngineConfig]) -> String {
    if !engines.iter().any(|e| e.name == base) {
        return base.to_string();
    }
    let mut i = 2;
    loop {
        let cand = format!("{base} ({i})");
        if !engines.iter().any(|e| e.name == cand) {
            return cand;
        }
        i += 1;
    }
}

fn go_command(model: Option<&str>, value: Option<u64>, max_depth: Option<u32>) -> String {
    // 最大深度作为“时间模式”的上限一起下发：`go movetime 1000 depth 12`，
    // 先到哪个条件就停，既保证每步不超时，也不会在必胜/必败局面里空耗。
    let depth = max_depth
        .filter(|d| *d > 0)
        .map(|d| d.clamp(1, 99));
    match (model, value) {
        (Some("time"), Some(v)) => match depth {
            Some(d) => format!("go movetime {} depth {}", v.clamp(10, 600_000), d),
            None => format!("go movetime {}", v.clamp(10, 600_000)),
        },
        (Some("depth"), Some(v)) => format!("go depth {}", v.clamp(1, 99)),
        (Some("nodes"), Some(v)) => format!("go nodes {}", v.clamp(100, 100_000_000)),
        _ => "go infinite".to_string(),
    }
}

fn start_engine(
    app: &AppHandle,
    cfg: &EngineConfig,
    grid: Arc<Mutex<Option<Grid>>>,
    searching: Arc<AtomicBool>,
    suppress_bestmove: Arc<AtomicBool>,
    draining: Arc<AtomicBool>,
) -> Result<EngineSession, String> {
    let (mut session, rx) = EngineSession::start(OsStr::new(&cfg.path), &[])
        .map_err(|_| "spawn_failed".to_string())?;
    draining.store(false, Ordering::SeqCst);
    let _ = session.send(&cfg.protocol);
    for (k, v) in &cfg.options {
        let cmd = if cfg.protocol == "uci" {
            format!("setoption name {k} value {v}")
        } else {
            format!("setoption {k} {v}")
        };
        let _ = session.send(&cmd);
    }

    let app = app.clone();
    std::thread::Builder::new()
        .name("engine-events".into())
        .spawn(move || {
            while let Ok(line) = rx.recv() {
                if let Some(info) = parse_info(&line) {
                    if info.pv.is_empty() {
                        continue;
                    }
                    // 换了局面：上一条搜索残留的 info 用的是旧局面，
                    // 拿新棋盘去翻译会翻出半中半英的乱码，直接丢掉。
                    if draining.load(Ordering::SeqCst) {
                        continue;
                    }
                    let pv: Vec<String> = info
                        .pv
                        .iter()
                        .filter(|m| step_for_board(m).is_some())
                        .cloned()
                        .collect();
                    let cn = {
                        let g = grid.lock().unwrap();
                        g.as_ref().map(|grid| translate_pv(grid, &pv)).unwrap_or_default()
                    };
                    let payload = InfoPayload {
                        depth: info.depth,
                        seldepth: info.seldepth,
                        multipv: info.multipv,
                        score_cp: info.score_cp,
                        score_mate: info.score_mate,
                        nodes: info.nodes,
                        nps: info.nps,
                        hashfull: info.hashfull,
                        time_ms: info.time_ms,
                        pv,
                        cn,
                    };
                    let _ = app.emit("engine://info", payload);
                } else if let Some(bm) = parse_bestmove(&line) {
                    // 旧搜索收尾了，后面的 info 才是新局面的
                    draining.store(false, Ordering::SeqCst);
                    let skipped = suppress_bestmove.swap(false, Ordering::SeqCst);
                    if skipped {
                        // bestmove produced by the stop issued before a new search
                        continue;
                    }
                    searching.store(false, Ordering::SeqCst);
                    let _ = app.emit(
                        "engine://bestmove",
                        BestMovePayload {
                            mv: bm.mv,
                            ponder: bm.ponder,
                        },
                    );
                }
            }
        })
        .map_err(|_| "spawn_failed".to_string())?;

    Ok(session)
}

#[tauri::command]
pub fn engine_settings(app: AppHandle) -> Result<EngineSettings, String> {
    Ok(load_settings(&app))
}

#[tauri::command]
pub async fn engine_add(app: AppHandle, path: String) -> Result<EngineConfig, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("probe_failed".into());
    }
    let probe_path = trimmed.clone();
    let probed = tauri::async_runtime::spawn_blocking(move || probe(OsStr::new(&probe_path), &[]))
        .await
        .map_err(|_| "probe_failed".to_string())?
        .map_err(|_| "spawn_failed".to_string())?
        .ok_or_else(|| "probe_failed".to_string())?;

    let mut settings = load_settings(&app);
    if let Some(existing) = settings
        .engines
        .iter()
        .find(|e| e.path.eq_ignore_ascii_case(&trimmed))
    {
        return Ok(existing.clone());
    }

    let base = Path::new(&trimmed)
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "engine".to_string());
    let name = unique_name(&base, &settings.engines);
    let mut options = BTreeMap::new();
    for o in probed.options {
        options.insert(o.name, o.value);
    }
    let cfg = EngineConfig {
        name,
        path: trimmed,
        protocol: probed.protocol.as_str().to_string(),
        options,
    };
    settings.engines.push(cfg.clone());
    if settings.selected.is_none() {
        settings.selected = Some(cfg.name.clone());
    }
    save_settings(&app, &settings)?;
    Ok(cfg)
}

#[tauri::command]
pub fn engine_remove(
    app: AppHandle,
    manager: State<EngineManager>,
    name: String,
) -> Result<EngineSettings, String> {
    let mut settings = load_settings(&app);
    settings.engines.retain(|e| e.name != name);
    if settings.selected.as_deref() == Some(name.as_str()) {
        settings.selected = settings.engines.first().map(|e| e.name.clone());
    }
    save_settings(&app, &settings)?;
    let stop = {
        let guard = manager.running.lock().unwrap();
        guard.as_ref().map(|r| r.name == name).unwrap_or(false)
    };
    if stop {
        manager.shutdown();
    }
    Ok(settings)
}

#[tauri::command]
pub fn engine_select(
    app: AppHandle,
    manager: State<EngineManager>,
    name: String,
) -> Result<EngineSettings, String> {
    let mut settings = load_settings(&app);
    if !settings.engines.iter().any(|e| e.name == name) {
        return Err("no_engine".into());
    }
    settings.selected = Some(name.clone());
    save_settings(&app, &settings)?;
    let stop = {
        let guard = manager.running.lock().unwrap();
        guard.as_ref().map(|r| r.name != name).unwrap_or(false)
    };
    if stop {
        manager.shutdown();
    }
    Ok(settings)
}

#[tauri::command]
pub fn engine_set_option(
    app: AppHandle,
    manager: State<EngineManager>,
    name: String,
    value: String,
) -> Result<EngineSettings, String> {
    let mut settings = load_settings(&app);
    let selected = settings
        .selected
        .clone()
        .ok_or_else(|| "no_engine".to_string())?;
    let cfg = settings
        .engines
        .iter_mut()
        .find(|e| e.name == selected)
        .ok_or_else(|| "no_engine".to_string())?;
    // 沿用探测时的大小写写法（Threads / Hash / hashsize…），引擎对大小写不敏感，
    // 但保持原样能避免同一项出现两条记录。
    let key = cfg
        .options
        .keys()
        .find(|k| k.eq_ignore_ascii_case(name.trim()))
        .cloned()
        .unwrap_or_else(|| name.trim().to_string());
    cfg.options.insert(key, value.trim().to_string());
    save_settings(&app, &settings)?;
    // 线程数/内存只能在新进程里生效：先收掉引擎，下次分析时按新配置重启。
    manager.shutdown();
    Ok(settings)
}

#[tauri::command]
pub fn engine_set_multipv(
    app: AppHandle,
    manager: State<EngineManager>,
    value: u32,
) -> Result<EngineSettings, String> {
    let mut settings = load_settings(&app);
    let selected = settings.selected.clone().ok_or_else(|| "no_engine".to_string())?;
    let v = value.clamp(1, 10).to_string();
    let cfg = settings
        .engines
        .iter_mut()
        .find(|e| e.name == selected)
        .ok_or_else(|| "no_engine".to_string())?;
    cfg.options.insert("MultiPV".to_string(), v.clone());
    save_settings(&app, &settings)?;
    manager.shutdown();
    Ok(settings)
}

#[tauri::command]
pub fn engine_analyze(
    app: AppHandle,
    manager: State<EngineManager>,
    book_manager: State<BookManager>,
    fen: String,
    moves: Vec<String>,
    model: Option<String>,
    value: Option<u64>,
    max_depth: Option<u32>,
) -> Result<(), String> {
    let grid = fen_to_board(&fen).ok_or_else(|| "bad_fen".to_string())?;
    *manager.grid.lock().unwrap() = Some(grid);
    let generation = manager.search_gen.fetch_add(1, Ordering::SeqCst) + 1;

    if matches!(model.as_deref(), Some(m) if m != "infinite") {
        let bsettings = load_book_settings(&app);
        if bsettings.enabled {
            let red_go = !matches!(fen.split_whitespace().nth(1), Some("b"));
            let off_manual = moves.len() / 2 >= bsettings.off_manual_steps as usize;
            let hit = book_manager
                .query(&grid, red_go, off_manual, book_rule_of(&bsettings))
                .into_iter()
                .next();
            if let Some(hit) = hit {
                if manager.searching.swap(false, Ordering::SeqCst) {
                    manager.suppress_bestmove.store(true, Ordering::SeqCst);
                    if let Some(r) = manager.running.lock().unwrap().as_mut() {
                        let _ = r.session.send("stop");
                    }
                }
                let delay = if bsettings.delay_end > 0
                    && bsettings.delay_end >= bsettings.delay_start
                {
                    book_delay(bsettings.delay_start, bsettings.delay_end)
                } else {
                    0
                };
                let app = app.clone();
                let gen_state = manager.search_gen.clone();
                let payload = BestMovePayload {
                    mv: Some(hit.mv),
                    ponder: None,
                };
                std::thread::Builder::new()
                    .name("book-move".into())
                    .spawn(move || {
                        if delay > 0 {
                            std::thread::sleep(Duration::from_millis(delay));
                        }
                        if gen_state.load(Ordering::SeqCst) == generation {
                            let _ = app.emit("engine://bestmove", payload);
                        }
                    })
                    .map_err(|_| "spawn_failed".to_string())?;
                return Ok(());
            }
        }
    }

    let settings = load_settings(&app);
    let cfg = settings
        .engines
        .iter()
        .find(|e| Some(&e.name) == settings.selected.as_ref())
        .cloned()
        .ok_or_else(|| "no_engine".to_string())?;

    let mut guard = manager.running.lock().unwrap();
    let need_start = guard
        .as_ref()
        .map(|r| r.name != cfg.name)
        .unwrap_or(true);
    if need_start {
        let old = guard.take();
        drop(guard);
        drop(old);
        manager.searching.store(false, Ordering::SeqCst);
        manager.suppress_bestmove.store(false, Ordering::SeqCst);
        let session = start_engine(
            &app,
            &cfg,
            manager.grid.clone(),
            manager.searching.clone(),
            manager.suppress_bestmove.clone(),
            manager.draining.clone(),
        )?;
        guard = manager.running.lock().unwrap();
        *guard = Some(Running {
            name: cfg.name.clone(),
            session,
        });
    }

    let running = guard.as_mut().ok_or_else(|| "spawn_failed".to_string())?;
    if manager.searching.swap(false, Ordering::SeqCst) {
        manager.suppress_bestmove.store(true, Ordering::SeqCst);
        manager.draining.store(true, Ordering::SeqCst);
        let _ = running.session.send("stop");
    } else {
        // 没有在跑的搜索，就没有残留 info 需要丢弃（防止上一次收尾没清干净）
        manager.draining.store(false, Ordering::SeqCst);
    }
    let mut pos = format!("position fen {fen}");
    if !moves.is_empty() {
        pos.push_str(" moves");
        for m in &moves {
            pos.push(' ');
            pos.push_str(m);
        }
    }
    let _ = running.session.send(&pos);
    manager.searching.store(true, Ordering::SeqCst);
    let _ = running
        .session
        .send(&go_command(model.as_deref(), value, max_depth));
    Ok(())
}

#[tauri::command]
pub fn engine_stop(manager: State<EngineManager>) -> Result<(), String> {
    manager.search_gen.fetch_add(1, Ordering::SeqCst);
    if manager.searching.load(Ordering::SeqCst) {
        manager.draining.store(true, Ordering::SeqCst);
    }
    if let Some(r) = manager.running.lock().unwrap().as_mut() {
        let _ = r.session.send("stop");
    }
    Ok(())
}

#[tauri::command]
pub fn engine_shutdown(manager: State<EngineManager>) -> Result<(), String> {
    manager.shutdown();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{book_delay, go_command};

    #[test]
    fn go_command_modes() {
        assert_eq!(go_command(Some("time"), Some(5000), None), "go movetime 5000");
        assert_eq!(go_command(Some("depth"), Some(12), None), "go depth 12");
        assert_eq!(go_command(Some("nodes"), Some(100_000), None), "go nodes 100000");
        assert_eq!(go_command(Some("infinite"), None, None), "go infinite");
        assert_eq!(go_command(None, None, None), "go infinite");
        assert_eq!(go_command(Some("bogus"), Some(1), None), "go infinite");
    }

    #[test]
    fn go_command_applies_max_depth() {
        // 时间模式叠加深度上限：先到哪个条件就停
        assert_eq!(
            go_command(Some("time"), Some(1000), Some(12)),
            "go movetime 1000 depth 12"
        );
        // 0 / None 表示不限深度
        assert_eq!(go_command(Some("time"), Some(1000), Some(0)), "go movetime 1000");
        assert_eq!(go_command(Some("time"), Some(1000), None), "go movetime 1000");
        // 固定深度/节点模式不受影响，深度仍按各自口径夹取
        assert_eq!(go_command(Some("depth"), Some(5), Some(12)), "go depth 5");
        assert_eq!(go_command(Some("nodes"), Some(1000), Some(12)), "go nodes 1000");
        // 上限本身也要夹到合法范围
        assert_eq!(
            go_command(Some("time"), Some(1000), Some(500)),
            "go movetime 1000 depth 99"
        );
    }

    #[test]
    fn go_command_clamps_values() {
        assert_eq!(go_command(Some("time"), Some(1), None), "go movetime 10");
        assert_eq!(go_command(Some("time"), Some(10_000_000), None), "go movetime 600000");
        assert_eq!(go_command(Some("depth"), Some(0), None), "go depth 1");
        assert_eq!(go_command(Some("depth"), Some(500), None), "go depth 99");
        assert_eq!(go_command(Some("nodes"), Some(1), None), "go nodes 100");
        assert_eq!(go_command(Some("nodes"), Some(u64::MAX), None), "go nodes 100000000");
    }

    #[test]
    fn book_delay_stays_in_range() {
        assert_eq!(book_delay(0, 0), 0);
        assert_eq!(book_delay(500, 500), 500);
        assert_eq!(book_delay(800, 300), 800);
        for _ in 0..100 {
            let d = book_delay(200, 700);
            assert!((200..700).contains(&d));
        }
    }
}
