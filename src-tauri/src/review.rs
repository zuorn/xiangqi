//! 棋谱复盘：逐局面搜索、按胜率损失打标、汇总双方准确率。
//!
//! 与实时分析完全隔离：这里另起一个引擎会话，串行「position → go → 等 bestmove」，
//! 不碰 `engine://info` / `engine://bestmove`，因此不会干扰面板显示，也不会误触发走子。

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};
use xq_core::{
    board_to_fen, fen_to_board, is_red, step_for_board, step_for_engine, tactic_list, translate,
    try_move, Grid,
};
use xq_engine::{parse_bestmove, parse_info, EngineSession};
use xq_formats::MoveRule;
use xq_review::{
    accuracy, classify_with, flip, is_brilliant, is_great, is_slow, mate_lost, overall_accuracy,
    win_percent, win_percent_raw, Badge, Class, Limits, Score,
};

use crate::books::{load_settings as load_book_settings, rule_of as book_rule_of, BookManager};

/// 前 24 个半回合（12 回合）以内命中的库招才算「谱着」。
const BOOK_PLIES: usize = 24;

#[derive(Clone, Default)]
pub struct ReviewManager {
    job: Arc<Mutex<Option<ActiveJob>>>,
}

struct ActiveJob {
    cancel: Arc<AtomicBool>,
    handle: Option<std::thread::JoinHandle<()>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRequest {
    pub fen: String,
    #[serde(default)]
    pub moves: Vec<String>,
    pub engine_path: String,
    #[serde(default)]
    pub options: BTreeMap<String, String>,
    #[serde(default)]
    pub protocol: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    /// 设置页的灵敏度档边界；缺省用标准档
    #[serde(default)]
    pub limits: Option<Limits>,
}

fn default_mode() -> String {
    "standard".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedMove {
    pub ply: u32,
    pub mv: String,
    pub cn: String,
    /// 走这步的一方是否红方
    pub red: bool,
    /// 走前胜率（行棋方视角）
    pub before: f64,
    /// 走后胜率（同一方视角）
    pub after: f64,
    /// 胜率损失（百分点）
    pub loss: f64,
    pub class: Class,
    pub badge: Option<Badge>,
    pub best_mv: Option<String>,
    pub cp_before: Option<i32>,
    pub mate_before: Option<i32>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassCounts {
    pub best: u32,
    pub excellent: u32,
    pub good: u32,
    pub inaccuracy: u32,
    pub mistake: u32,
    pub blunder: u32,
    pub missed_win: u32,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SideStat {
    pub accuracy: f64,
    pub avg_loss: f64,
    pub moves: u32,
    pub counts: ClassCounts,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DonePayload {
    items: Vec<ReviewedMove>,
    red: SideStat,
    black: SideStat,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressPayload {
    completed: u32,
    total: u32,
    item: ReviewedMove,
}

struct Position {
    fen: String,
    grid: Grid,
    red_go: bool,
}

struct ProbeOutcome {
    score: Score,
    best: Option<String>,
    second: Option<Score>,
}

#[tauri::command]
pub fn review_start(
    app: AppHandle,
    manager: State<'_, ReviewManager>,
    req: ReviewRequest,
) -> Result<(), String> {
    if req.engine_path.trim().is_empty() {
        return Err("no_engine".into());
    }
    let mut slot = manager.job.lock().map_err(|_| "busy".to_string())?;
    if slot.is_some() {
        return Err("busy".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    slot.replace(ActiveJob {
        cancel: cancel.clone(),
        handle: None,
    });
    drop(slot);

    let manager = manager.inner().clone();
    let store_back = manager.clone();
    let worker = std::thread::Builder::new()
        .name("review-worker".into())
        .spawn(move || {
            let result = run_review(&app, &cancel, &req);
            if let Err(message) = result {
                if !cancel.load(Ordering::SeqCst) {
                    let _ = app.emit("review://error", json!({ "message": message }));
                }
            }
            if let Ok(mut slot) = manager.job.lock() {
                slot.take();
            }
        })
        .map_err(|_| "spawn_failed".to_string())?;
    if let Ok(mut slot) = store_back.job.lock() {
        if let Some(job) = slot.as_mut() {
            job.handle = Some(worker);
        }
    }
    Ok(())
}

#[tauri::command]
pub fn review_cancel(manager: State<'_, ReviewManager>) -> Result<(), String> {
    if let Ok(mut slot) = manager.job.lock() {
        if let Some(job) = slot.as_mut() {
            job.cancel.store(true, Ordering::SeqCst);
        }
    }
    // 等最多 1.2 秒让搜索线程收尾：否则用户点完取消马上重开，会撞上「busy」
    let deadline = Instant::now() + Duration::from_millis(1200);
    loop {
        let done = manager.job.lock().map(|s| s.is_none()).unwrap_or(true);
        if done || Instant::now() > deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(40));
    }
    Ok(())
}

fn budget(mode: &str) -> (u32, bool) {
    match mode {
        "quick" => (12, false),
        "thorough" => (20, true),
        _ => (16, false),
    }
}

fn run_review(app: &AppHandle, cancel: &Arc<AtomicBool>, req: &ReviewRequest) -> Result<(), String> {
    let positions = build_positions(&req.fen, &req.moves)?;
    let total = req.moves.len() as u32;
    let (depth, thorough) = budget(&req.mode);
    let limits = req.limits.unwrap_or_default().sanitized();
    let book_settings = load_book_settings(app);
    let books = app.state::<BookManager>();
    let book = BookContext {
        enabled: book_settings.enabled,
        rule: book_rule_of(&book_settings),
        // 复盘只查「这步在库里有没有」，不受界面上「手动关库」开关影响
        off_manual: false,
        books: books.inner(),
    };

    let (mut session, rx) = EngineSession::start(OsStr::new(&req.engine_path), &[])
        .map_err(|e| format!("start_engine_failed: {e}"))?;
    handshake(&mut session, &rx, &req.protocol)?;
    apply_options(&mut session, &rx, &req.protocol, &req.options)?;

    let mut evals: Vec<Option<ProbeOutcome>> = Vec::with_capacity(positions.len());
    let mut failed = 0u32;
    for (index, pos) in positions.iter().enumerate() {
        check_cancel(cancel)?;
        // 无着可走的局面（行棋方已被将死）：引擎只会回 `bestmove (none)`，
        // 没有任何可用分。这里直接按「行棋方输」给 mate 0，不启引擎。
        // 绝大多数棋谱以绝杀收尾，不特判的话每次复盘都会卡在最后一格。
        let outcome = if !has_legal_move(&pos.grid, pos.red_go) {
            Some(ProbeOutcome {
                score: Score::Mate(0),
                best: None,
                second: None,
            })
        } else {
            match probe(&mut session, &rx, &pos.fen, depth, None, cancel) {
                Ok(outcome) => Some(outcome),
                // 用户取消：整盘立刻停
                Err(e) if e == "cancelled" => return Err(e),
                // 引擎进程没了：后面的局面也没得算
                Err(e) if e == "engine_dead" => return Err(e),
                // 单个局面拿不到分：留空继续，别让一格拖垮整盘；
                // 连续三次都失败说明引擎本身有问题，直接报错。
                Err(e) => {
                    failed += 1;
                    if failed >= 3 {
                        return Err(e);
                    }
                    None
                }
            }
        };
        evals.push(outcome);
        // 每分析完一个局面报一次，进度条不会「一跳到底」
        let _ = app.emit(
            "review://scan",
            json!({ "done": index + 1, "total": positions.len() }),
        );
    }

    // 彻底模式：实际着法就是引擎首选时，再搜一次「排除这步」的次优，用于判定绝佳。
    if thorough {
        for index in 0..req.moves.len() {
            check_cancel(cancel)?;
            let pos = &positions[index];
            let mv = &req.moves[index];
            let best = evals[index].as_ref().and_then(|e| e.best.clone());
            if best.as_deref() != Some(mv.as_str()) {
                continue;
            }
            let alternatives = legal_except(&pos.grid, pos.red_go, mv);
            if alternatives.is_empty() {
                continue;
            }
            if let Ok(second) =
                probe(&mut session, &rx, &pos.fen, depth, Some(alternatives.as_slice()), cancel)
            {
                if let Some(Some(outcome)) = evals.get_mut(index) {
                    outcome.second = Some(second.score);
                }
            }
        }
    }

    let mut items: Vec<ReviewedMove> = Vec::with_capacity(req.moves.len());
    for index in 0..req.moves.len() {
        let (Some(current), Some(next)) = (evals[index].as_ref(), evals[index + 1].as_ref()) else {
            continue;
        };
        let pos = &positions[index];
        let mv = &req.moves[index];
        let before = win_percent(current.score);
        let after_raw = flip(win_percent_raw(next.score));
        let after = flip(win_percent(next.score));
        let is_best = current.best.as_deref() == Some(mv.as_str());
        let lost_mate = mate_lost(mate_of(current.score), mate_of(next.score), is_best);
        let class = classify_with(limits, before, after, after_raw, is_best, lost_mate);
        items.push(ReviewedMove {
            ply: index as u32,
            mv: mv.clone(),
            cn: translate(&pos.grid, mv, false),
            red: pos.red_go,
            before: round1(before),
            after: round1(after),
            // 走成绝杀时 after 会顶到上界，比 before 高，损失按 0 记（负损失没意义）
            loss: round1((before - after).max(0.0)),
            class,
            badge: None,
            best_mv: current.best.clone(),
            cp_before: cp_of(current.score),
            mate_before: mate_of(current.score),
        });
    }

    // 第二遍：附加标记依赖前后两步的分类（比如「对方失误你也没抓住」），必须等分类全算完。
    let classes: Vec<Class> = items.iter().map(|m| m.class).collect();
    for (index, item) in items.iter_mut().enumerate() {
        check_cancel(cancel)?;
        let pos = &positions[index];
        let next_best = evals[index + 1].as_ref().and_then(|e| e.best.clone());
        let second = second_score(&evals, index);
        let legal = legal_except(&pos.grid, pos.red_go, &item.mv).len() + 1;
        let is_book = book.is_book(pos, &item.mv, index);
        let is_best = evals[index]
            .as_ref()
            .and_then(|e| e.best.clone())
            .as_deref()
            == Some(item.mv.as_str());

        if thorough && !is_book && item.class != Class::MissedWin {
            let sacrifice = sacrifice_evidence(
                &positions[index].grid,
                &positions[index + 1].grid,
                pos.red_go,
                next_best.as_deref(),
            );
            if is_brilliant(item.loss, item.after, sacrifice) {
                item.badge = Some(Badge::Brilliant);
            } else if is_great(is_best, item.before, second.map(win_percent), legal) {
                item.badge = Some(Badge::Great);
            }
        }

        if item.badge.is_none() {
            if is_book {
                item.badge = Some(Badge::Book);
            } else if item.class != Class::MissedWin
                && is_slow(
                    mate_of_score(evals[index].as_ref()),
                    mate_of_score(evals[index + 1].as_ref()),
                )
            {
                item.badge = Some(Badge::Slow);
            } else if index > 0
                && matches!(item.class, Class::Mistake | Class::Blunder)
                && matches!(
                    classes[index - 1],
                    Class::Mistake | Class::Blunder | Class::MissedWin
                )
            {
                item.badge = Some(Badge::Miss);
            }
        }
    }

    let (red, black) = summarize(&items);
    for (index, item) in items.iter().enumerate() {
        let _ = app.emit(
            "review://progress",
            ProgressPayload {
                completed: index as u32 + 1,
                total,
                item: item.clone(),
            },
        );
    }
    let _ = app.emit(
        "review://done",
        DonePayload {
            items,
            red,
            black,
        },
    );
    Ok(())
}

fn check_cancel(cancel: &Arc<AtomicBool>) -> Result<(), String> {
    if cancel.load(Ordering::SeqCst) {
        Err("cancelled".into())
    } else {
        Ok(())
    }
}

/// 这个局面还有没有真正合法的着法。`tactic_list` 只给伪合法着法（不判送将），
/// 所以还要逐着过一遍 `try_move`，否则「被将死」的局面会被当成还有着可走。
fn has_legal_move(grid: &Grid, red_go: bool) -> bool {
    tactic_list(grid, red_go)
        .into_iter()
        .any(|step| try_move(grid, step.start, step.end).is_ok())
}

fn build_positions(fen: &str, moves: &[String]) -> Result<Vec<Position>, String> {
    let mut grid = fen_to_board(fen).ok_or("bad_fen")?;
    let mut red_go = !matches!(fen.split_whitespace().nth(1), Some("b"));
    let mut out = vec![Position {
        fen: board_to_fen(&grid, Some(red_go)),
        grid,
        red_go,
    }];
    for mv in moves {
        let step = step_for_board(mv).ok_or("bad_move")?;
        let (next, _) = try_move(&grid, step.start, step.end).map_err(|_| "illegal_move")?;
        grid = next;
        red_go = !red_go;
        out.push(Position {
            fen: board_to_fen(&grid, Some(red_go)),
            grid,
            red_go,
        });
    }
    Ok(out)
}

fn handshake(
    session: &mut EngineSession,
    rx: &Receiver<String>,
    protocol: &str,
) -> Result<(), String> {
    let cmd = if protocol == "ucci" { "ucci" } else { "uci" };
    session.send(cmd).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_millis(4000);
    loop {
        let remain = deadline
            .checked_duration_since(Instant::now())
            .ok_or("handshake_timeout")?;
        match rx.recv_timeout(remain) {
            Ok(line) => {
                let line = line.trim();
                if line == "uciok" || line == "ucciok" {
                    return Ok(());
                }
            }
            Err(_) => return Err("handshake_timeout".into()),
        }
    }
}

fn apply_options(
    session: &mut EngineSession,
    rx: &Receiver<String>,
    protocol: &str,
    options: &BTreeMap<String, String>,
) -> Result<(), String> {
    let uci = protocol != "ucci";
    for (name, value) in options {
        if name.eq_ignore_ascii_case("MultiPV") {
            continue;
        }
        let cmd = if uci {
            format!("setoption name {name} value {value}")
        } else {
            format!("setoption {name} {value}")
        };
        session.send(&cmd).map_err(|e| e.to_string())?;
    }
    session
        .send(if uci {
            "setoption name MultiPV value 1"
        } else {
            "setoption MultiPV 1"
        })
        .map_err(|e| e.to_string())?;
    session.send("isready").map_err(|e| e.to_string())?;
    // 等 readyok：最多 2 秒，等不到也不影响后续（引擎一般按顺序处理命令）
    let deadline = Instant::now() + Duration::from_millis(2000);
    while let Some(remain) = deadline.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(remain) {
            Ok(line) if line.trim() == "readyok" => break,
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    Ok(())
}

fn probe(
    session: &mut EngineSession,
    rx: &Receiver<String>,
    fen: &str,
    depth: u32,
    search_moves: Option<&[String]>,
    cancel: &AtomicBool,
) -> Result<ProbeOutcome, String> {
    session
        .send(&format!("position fen {fen}"))
        .map_err(|e| e.to_string())?;
    let mut go = format!("go depth {}", depth.clamp(1, 40));
    if let Some(list) = search_moves {
        if !list.is_empty() {
            go.push_str(" searchmoves ");
            go.push_str(&list.join(" "));
        }
    }
    session.send(&go).map_err(|e| e.to_string())?;

    let deadline = Instant::now() + Duration::from_secs(60);
    let mut last: Option<Score> = None;
    loop {
        if cancel.load(Ordering::SeqCst) {
            let _ = session.send("stop");
            return Err("cancelled".into());
        }
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(line) => {
                if let Some(info) = parse_info(&line) {
                    // 只收 MultiPV 1 的分。注意不能要求 pv 非空：
                    // 无着可走的局面皮卡鱼只回 `info depth 0 score mate 0`（不带 pv），
                    // 用 pv 卡条件会把唯一的分扔掉，进而在 bestmove 处判成 no_info。
                    if info.multipv.unwrap_or(1) != 1 {
                        continue;
                    }
                    if let Some(score) = Score::from_parts(info.score_cp, info.score_mate) {
                        last = Some(score);
                    }
                } else if let Some(best) = parse_bestmove(&line) {
                    let score = last.ok_or("no_info")?;
                    return Ok(ProbeOutcome {
                        score,
                        best: best.mv,
                        second: None,
                    });
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                if Instant::now() > deadline {
                    let _ = session.send("stop");
                    return Err("timeout".into());
                }
            }
            Err(RecvTimeoutError::Disconnected) => return Err("engine_dead".into()),
        }
    }
}

fn legal_except(grid: &Grid, red_go: bool, mv: &str) -> Vec<String> {
    tactic_list(grid, red_go)
        .into_iter()
        .filter(|&step| try_move(grid, step.start, step.end).is_ok())
        .map(step_for_engine)
        .filter(|m| m != mv)
        .collect()
}

fn second_score(evals: &[Option<ProbeOutcome>], index: usize) -> Option<Score> {
    evals.get(index).and_then(|e| e.as_ref()).and_then(|e| e.second)
}

fn cp_of(score: Score) -> Option<i32> {
    match score {
        Score::Cp(cp) => Some(cp),
        Score::Mate(_) => None,
    }
}

fn mate_of(score: Score) -> Option<i32> {
    match score {
        Score::Mate(m) => Some(m),
        Score::Cp(_) => None,
    }
}

fn mate_of_score(score: Option<&ProbeOutcome>) -> Option<i32> {
    score.and_then(|e| mate_of(e.score))
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn piece_value(c: char) -> i32 {
    match c.to_ascii_lowercase() {
        'r' => 9,
        'n' | 'c' => 4,
        'a' | 'b' => 2,
        'p' => 1,
        _ => 0,
    }
}

fn balance(grid: &Grid, red: bool) -> i32 {
    let mut sum = 0;
    for row in grid {
        for &c in row {
            if c == ' ' {
                continue;
            }
            let value = piece_value(c);
            sum += if is_red(c) == red { value } else { -value };
        }
    }
    sum
}

/// 弃子证据：对方最佳应手吃掉我方一枚价值 ≥2 的子，且吃完后净子力比走前还少 3 分以上。
fn sacrifice_evidence(before: &Grid, after: &Grid, red: bool, reply: Option<&str>) -> bool {
    let Some(mv) = reply else {
        return false;
    };
    let Some(step) = step_for_board(mv) else {
        return false;
    };
    let victim = after[step.end.y as usize][step.end.x as usize];
    if victim == ' ' || is_red(victim) != red {
        return false;
    }
    let value = piece_value(victim);
    if value < 2 {
        return false;
    }
    balance(after, red) - value <= balance(before, red) - 3
}

fn summarize(items: &[ReviewedMove]) -> (SideStat, SideStat) {
    let mut red = SideStat::default();
    let mut black = SideStat::default();
    let mut red_acc = Vec::new();
    let mut black_acc = Vec::new();
    let mut red_loss = 0.0;
    let mut black_loss = 0.0;

    for item in items {
        let acc = accuracy(item.before, item.after);
        if item.red {
            red.moves += 1;
            red_loss += item.loss;
            red_acc.push(acc);
            count(&mut red.counts, item.class);
        } else {
            black.moves += 1;
            black_loss += item.loss;
            black_acc.push(acc);
            count(&mut black.counts, item.class);
        }
    }

    if red.moves > 0 {
        red.avg_loss = round1(red_loss / red.moves as f64);
        red.accuracy = round1(overall_accuracy(&red_acc));
    }
    if black.moves > 0 {
        black.avg_loss = round1(black_loss / black.moves as f64);
        black.accuracy = round1(overall_accuracy(&black_acc));
    }
    (red, black)
}

fn count(counts: &mut ClassCounts, class: Class) {
    match class {
        Class::Best => counts.best += 1,
        Class::Excellent => counts.excellent += 1,
        Class::Good => counts.good += 1,
        Class::Inaccuracy => counts.inaccuracy += 1,
        Class::Mistake => counts.mistake += 1,
        Class::Blunder => counts.blunder += 1,
        Class::MissedWin => counts.missed_win += 1,
    }
}

struct BookContext<'a> {
    enabled: bool,
    rule: MoveRule,
    off_manual: bool,
    books: &'a BookManager,
}

impl BookContext<'_> {
    fn is_book(&self, pos: &Position, mv: &str, ply: usize) -> bool {
        if !self.enabled || ply >= BOOK_PLIES {
            return false;
        }
        self.books
            .query(&pos.grid, pos.red_go, self.off_manual, self.rule)
            .iter()
            .any(|e| e.mv == mv)
    }
}

// ---------- 单步即时评级（走一步就出分，不落盘、不积累） ----------

/// 补算会话的并发闸门：同一时刻只跑一个，预搜与正式评分共用。
static STEP_BUSY: AtomicBool = AtomicBool::new(false);

/// 预搜中断标志：用户一落子，正式评分就把它立起来，让预搜停搜让位。
/// 预搜是可有可无的活，被打断不损失任何正式结果。
static PROBE_CANCEL: AtomicBool = AtomicBool::new(false);

/// 拿到闸门后负责在退出时放掉（含提前 return / panic 路径）。
struct StepGuard;
impl Drop for StepGuard {
    fn drop(&mut self) {
        STEP_BUSY.store(false, Ordering::SeqCst);
    }
}

/// 保温的补搜会话：连走时复用同一个引擎进程，省掉每手「起进程→握手→设参数」。
struct Warm {
    session: EngineSession,
    rx: Receiver<String>,
    /// 引擎路径 + 协议 + 参数的指纹：换引擎或改参数就拆掉重建
    key: String,
    last_used: Instant,
}

static WARM: Mutex<Option<Warm>> = Mutex::new(None);

/// 闲置 2 分钟自动退位：不下棋时不留一个引擎进程常驻。
const WARM_IDLE: Duration = Duration::from_secs(120);

fn warm_key(path: &str, protocol: &str, options: &BTreeMap<String, String>) -> String {
    format!("{path}\u{1}{protocol}\u{1}{options:?}")
}

/// 取一个可用的保温会话（调用方必须已持有 STEP_BUSY）。
/// 指纹不符 / 闲置超时 / 进程已死时重建；重建失败返回 Err，旧进程由 Drop 收掉。
fn warm_acquire(
    path: &str,
    protocol: &str,
    options: &BTreeMap<String, String>,
) -> Result<std::sync::MutexGuard<'static, Option<Warm>>, String> {
    let mut guard = WARM.lock().unwrap_or_else(|e| e.into_inner());
    let key = warm_key(path, protocol, options);
    let usable = guard
        .as_mut()
        .map(|w| w.key == key && w.last_used.elapsed() < WARM_IDLE && w.session.is_alive())
        .unwrap_or(false);
    if !usable {
        *guard = None;
        let (mut session, rx) = EngineSession::start(OsStr::new(path), &[])
            .map_err(|e| format!("start_engine_failed: {e}"))?;
        handshake(&mut session, &rx, protocol)?;
        apply_options(&mut session, &rx, protocol, options)?;
        *guard = Some(Warm {
            session,
            rx,
            key,
            last_used: Instant::now(),
        });
    }
    Ok(guard)
}

/// 释放保温会话：应用退出时调用，不留孤儿引擎进程。
pub fn warm_shutdown() {
    *WARM.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// stop 打断搜索后，等引擎把 bestmove 吐出来清空管道，会话才能接着复用。
fn drain_bestmove(rx: &Receiver<String>) -> bool {
    let deadline = Instant::now() + Duration::from_millis(2000);
    while let Some(remain) = deadline.checked_duration_since(Instant::now()) {
        match rx.recv_timeout(remain.min(Duration::from_millis(100))) {
            Ok(line) => {
                if parse_bestmove(&line).is_some() {
                    return true;
                }
            }
            Err(RecvTimeoutError::Timeout) => continue,
            Err(RecvTimeoutError::Disconnected) => return false,
        }
    }
    false
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RateRequest {
    pub before_cp: Option<i32>,
    pub before_mate: Option<i32>,
    pub after_cp: Option<i32>,
    pub after_mate: Option<i32>,
    #[serde(default)]
    pub best: bool,
    #[serde(default)]
    pub limits: Option<Limits>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepRateRequest {
    pub fen_before: String,
    pub fen_after: String,
    pub mv: String,
    pub engine_path: String,
    #[serde(default)]
    pub options: BTreeMap<String, String>,
    #[serde(default)]
    pub protocol: String,
    #[serde(default)]
    pub depth: Option<u32>,
    #[serde(default)]
    pub limits: Option<Limits>,
    /// 预搜好的走前基准：带上它就只搜走后一个局面，耗时近乎减半
    #[serde(default)]
    pub before: Option<BeforeScore>,
}

/// 走前局面的预搜基准（行棋方视角），来自 review_probe。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeforeScore {
    pub cp: Option<i32>,
    pub mate: Option<i32>,
    #[serde(default)]
    pub best_mv: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateResult {
    pub class: Class,
    /// 胜率损失（百分点）
    pub loss: f64,
    /// 走前胜率（本方视角）
    pub before: f64,
    /// 走后胜率（本方视角）
    pub after: f64,
    /// 这步就是引擎首选
    pub best: bool,
}

/// 由两个局面分（都是行棋方视角）算这一手的档位。复盘与实时共用这一条口径。
fn rate_of(before: Score, after: Score, best: bool, limits: Limits) -> RateResult {
    let before_win = win_percent(before);
    let after_raw = flip(win_percent_raw(after));
    let after_win = flip(win_percent(after));
    let lost = mate_lost(mate_of(before), mate_of(after), best);
    RateResult {
        class: classify_with(limits, before_win, after_win, after_raw, best, lost),
        loss: round1((before_win - after_win).max(0.0)),
        before: round1(before_win),
        after: round1(after_win),
        best,
    }
}

/// 已经有实时分析分数时走这条：纯计算，微秒级，不起引擎。
#[tauri::command]
pub fn review_rate(req: RateRequest) -> Result<RateResult, String> {
    let before = Score::from_parts(req.before_cp, req.before_mate).ok_or("no_score")?;
    let after = Score::from_parts(req.after_cp, req.after_mate).ok_or("no_score")?;
    Ok(rate_of(
        before,
        after,
        req.best,
        req.limits.unwrap_or_default(),
    ))
}

/// 没有实时分数（引擎没开分析）时走这条：另起一个会话补搜走前/走后，约 0.8–1.6 秒。
#[tauri::command]
pub async fn review_step_rate(req: StepRateRequest) -> Result<RateResult, String> {
    tauri::async_runtime::spawn_blocking(move || step_rate(req))
        .await
        .map_err(|e| format!("join_failed: {e}"))?
}

fn step_rate(req: StepRateRequest) -> Result<RateResult, String> {
    if req.engine_path.trim().is_empty() {
        return Err("no_engine".into());
    }
    // 预搜可有可无：正式评分一进场就立中断旗，让正在跑的预搜停搜让位
    PROBE_CANCEL.store(true, Ordering::SeqCst);
    // 闸门被占（多半是预搜正在让位）时短暂等待而不是直接失败：
    // 预搜 50ms 内响应 stop，一般百来毫秒就能交出闸门
    let deadline = Instant::now() + Duration::from_millis(1500);
    while STEP_BUSY.swap(true, Ordering::SeqCst) {
        if Instant::now() >= deadline {
            return Err("busy".into());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let _guard = StepGuard;

    let depth = req.depth.unwrap_or(12).clamp(6, 30);
    let cancel = AtomicBool::new(false);
    let mut warm = warm_acquire(&req.engine_path, &req.protocol, &req.options)?;
    let w = warm.as_mut().expect("warm session just acquired");
    let result = (|| -> Result<(ProbeOutcome, ProbeOutcome), String> {
        let before = match &req.before {
            Some(b) => ProbeOutcome {
                score: Score::from_parts(b.cp, b.mate).ok_or("bad_before_score")?,
                best: b.best_mv.clone(),
                second: None,
            },
            None => probe(&mut w.session, &w.rx, &req.fen_before, depth, None, &cancel)?,
        };
        let after = probe(&mut w.session, &w.rx, &req.fen_after, depth, None, &cancel)?;
        Ok((before, after))
    })();
    w.last_used = Instant::now();
    match result {
        Ok((before, after)) => {
            let is_best = before.best.as_deref() == Some(req.mv.as_str());
            Ok(rate_of(
                before.score,
                after.score,
                is_best,
                req.limits.unwrap_or_default(),
            ))
        }
        Err(e) => {
            // 搜索中途出错：管道状态不明，弃掉会话，下一手重建
            *warm = None;
            Err(e)
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeRequest {
    pub fen: String,
    pub engine_path: String,
    #[serde(default)]
    pub options: BTreeMap<String, String>,
    #[serde(default)]
    pub protocol: String,
    #[serde(default)]
    pub depth: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResult {
    pub cp: Option<i32>,
    pub mate: Option<i32>,
    pub best_mv: Option<String>,
    pub depth: u32,
}

/// 预搜单个局面：辅助走子趁用户思考时先把走前基准算好。
/// 与正式评分共用保温会话和闸门；闸门被占就直接放弃——预搜只是锦上添花。
#[tauri::command]
pub async fn review_probe(req: ProbeRequest) -> Result<ProbeResult, String> {
    tauri::async_runtime::spawn_blocking(move || probe_one(req))
        .await
        .map_err(|e| format!("join_failed: {e}"))?
}

fn probe_one(req: ProbeRequest) -> Result<ProbeResult, String> {
    if req.engine_path.trim().is_empty() {
        return Err("no_engine".into());
    }
    if STEP_BUSY.swap(true, Ordering::SeqCst) {
        return Err("busy".into());
    }
    let _guard = StepGuard;
    PROBE_CANCEL.store(false, Ordering::SeqCst);

    let depth = req.depth.unwrap_or(8).clamp(4, 30);
    let mut warm = warm_acquire(&req.engine_path, &req.protocol, &req.options)?;
    let w = warm.as_mut().expect("warm session just acquired");
    let out = probe(&mut w.session, &w.rx, &req.fen, depth, None, &PROBE_CANCEL);
    w.last_used = Instant::now();
    match out {
        Ok(o) => Ok(ProbeResult {
            cp: cp_of(o.score),
            mate: mate_of(o.score),
            best_mv: o.best,
            depth,
        }),
        Err(e) => {
            // 被正式评分打断：等 bestmove 清空管道，会话保持温热；清不干净就弃掉
            if !(e == "cancelled" && drain_bestmove(&w.rx)) {
                *warm = None;
            }
            Err(e)
        }
    }
}

/// 中断正在跑的预搜：用户落子瞬间调用，给正式评分腾出会话与闸门。
#[tauri::command]
pub fn review_probe_cancel() {
    PROBE_CANCEL.store(true, Ordering::SeqCst);
}
