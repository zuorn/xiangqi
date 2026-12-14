//! 图形连线：点击目标窗口，截屏 YOLO 识别，自动同步走子。
//!
//! 扫描循环、棋盘对比、动画确认与 Java 版 `AbstractGraphLinker` 一致；
//! 本里程碑只实现前台模式（截屏 + 鼠标点击）与 YOLO 识别。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use xq_core::{
    board_to_fen, can_go, fen_to_board, is_jiang, is_red, validate_board, Grid, Point, EMPTY,
    INIT_FEN,
};
use xq_recognition::BoardRect;

use crate::recognition::RecognitionManager;

#[cfg(windows)]
mod win;
#[cfg(not(windows))]
mod win {
    use std::sync::atomic::AtomicBool;

    use image::RgbImage;

    pub fn pick_window(_stop: &AtomicBool) -> Option<isize> {
        None
    }
    pub fn is_window(_hwnd: isize) -> bool {
        false
    }
    pub fn window_rect(_hwnd: isize) -> Option<(i32, i32, i32, i32)> {
        None
    }
    pub fn capture(_x: i32, _y: i32, _w: i32, _h: i32) -> Option<RgbImage> {
        None
    }
    pub fn click(_p1: (i32, i32), _p2: (i32, i32), _click_delay: u64, _inter_gap: u64) {}
}

/// `ChessRecognizer.PADDING`
const PADDING: f64 = 0.8;

const SCAN_TIMER_MS: u64 = 2000;
const INVALID_TIMER_MS: u64 = 3000;
const NEW_GAME_TIMER_MS: u64 = 5000;
/// 同一手棋重复点击的保护窗口：平台还没吃掉上一手时，不要反复点同一对坐标。
/// 与用户可调的「走法间隔」配合：间隔到了，但盘面还没更新就先不重点。
const REPEAT_CLICK_GUARD_MS: u128 = 1500;
/// 一手棋内“点起点 → 点落点”之间的固定停顿。太短会被平台判成拖拽，
/// 所以不开放配置，走法间隔只负责「两次走子之间」的节奏。
const INTER_CLICK_GAP_MS: u64 = 50;
/// 动画确认时两次取图的间隔下限：确认间隔填 0 也不要把扫描线程打成忙等。
const CONFIRM_MIN_GAP_MS: u64 = 30;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkConfig {
    /// 扫描间隔：每轮截屏识别之间的等待
    #[serde(default = "default_scan_time")]
    pub scan_time: u64,
    /// 点击延迟：鼠标按下与抬起之间的停顿
    #[serde(default = "default_click_delay")]
    pub click_delay: u64,
    /// 走法间隔：两次走子（两对点击）之间的最小间隔
    #[serde(default = "default_move_delay")]
    pub move_delay: u64,
    /// 动画确认：检测到落子动画时等动画结束再确认局面
    #[serde(default = "default_animation")]
    pub animation: bool,
    /// 确认间隔：动画确认时两次取图之间的等待
    #[serde(default = "default_animation_delay")]
    pub animation_delay: u64,
    /// 混合识别（模板）开关；当前版本仅 YOLO，保留字段供后续接入
    #[allow(dead_code)]
    #[serde(default)]
    pub mixed: bool,
}

fn default_scan_time() -> u64 {
    10
}
fn default_click_delay() -> u64 {
    // 按下到抬起的保持时长：平台判定单击主要看两次点击的间距（INTER_CLICK_GAP_MS），
    // 与这里无关，10ms 足够
    10
}
fn default_move_delay() -> u64 {
    10
}
fn default_animation() -> bool {
    true
}
fn default_animation_delay() -> u64 {
    10
}

impl Default for LinkConfig {
    fn default() -> Self {
        Self {
            scan_time: default_scan_time(),
            click_delay: default_click_delay(),
            move_delay: default_move_delay(),
            animation: default_animation(),
            animation_delay: default_animation_delay(),
            mixed: false,
        }
    }
}

struct LinkState {
    running: bool,
    session: u64,
    stop: Arc<AtomicBool>,
    config: LinkConfig,
    engine_board: Grid,
    thinking: bool,
    watch: bool,
    robot_black: bool,
    reverse: bool,
    hwnd: Option<isize>,
    board: Option<BoardRect>,
    last_click: Option<Instant>,
    /// 上一次点出去的那手棋（棋盘坐标，未做翻转），用于挡住同一手的重复点击
    last_click_move: Option<(i32, i32, i32, i32)>,
    /// 已经点出去、但还没在画面上看到落地的那一手：识别回同一局面时回执给前端
    awaiting_ack: Option<(i32, i32, i32, i32)>,
    /// link_update 的代数：每收一次前端局面自增，扫描线程据此「有新局面立刻醒」
    update_seq: u64,
}

impl LinkState {
    fn new() -> Self {
        Self {
            running: false,
            session: 0,
            stop: Arc::new(AtomicBool::new(true)),
            config: LinkConfig::default(),
            engine_board: empty_grid(),
            thinking: false,
            watch: false,
            robot_black: false,
            reverse: false,
            hwnd: None,
            board: None,
            last_click: None,
            last_click_move: None,
            awaiting_ack: None,
            update_seq: 0,
        }
    }
}

pub struct LinkManager {
    inner: Arc<Mutex<LinkState>>,
    /// 与 inner 配对的唤醒铃：update 写入新局面 / 停止连线时敲一下，
    /// 扫描线程不用干等满一个扫描间隔
    wake: Arc<Condvar>,
}

impl LinkManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(LinkState::new())),
            wake: Arc::new(Condvar::new()),
        }
    }

    pub fn stop(&self) {
        {
            let mut state = lock(&self.inner);
            state.stop.store(true, Ordering::SeqCst);
            state.running = false;
            state.hwnd = None;
            state.board = None;
        }
        self.wake.notify_all();
    }
}

fn lock(state: &Arc<Mutex<LinkState>>) -> MutexGuard<'_, LinkState> {
    state.lock().unwrap_or_else(|e| e.into_inner())
}

fn empty_grid() -> Grid {
    [[EMPTY; 9]; 10]
}

#[derive(Debug, Clone, Serialize)]
struct StatusPayload {
    status: &'static str,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
struct InitPayload {
    fen: String,
    reverse: bool,
}

#[derive(Debug, Clone, Serialize)]
struct MovePayload {
    x1: i32,
    y1: i32,
    x2: i32,
    y2: i32,
}

fn emit_status(app: &AppHandle, status: &'static str, message: &str) {
    let _ = app.emit(
        "link://status",
        StatusPayload {
            status,
            message: message.to_string(),
        },
    );
}

fn emit_init(app: &AppHandle, fen: String, reverse: bool) {
    let _ = app.emit("link://init", InitPayload { fen, reverse });
}

fn emit_move(app: &AppHandle, action: &Action) {
    let _ = app.emit(
        "link://move",
        MovePayload {
            x1: action.x1,
            y1: action.y1,
            x2: action.x2,
            y2: action.y2,
        },
    );
}

/// 点出去的那一手在画面上确认落地了：辅助走子据此解锁棋盘。
fn emit_synced(app: &AppHandle, mv: (i32, i32, i32, i32)) {
    let _ = app.emit(
        "link://synced",
        MovePayload {
            x1: mv.0,
            y1: mv.1,
            x2: mv.2,
            y2: mv.3,
        },
    );
}

#[tauri::command]
pub fn link_start(
    app: AppHandle,
    state: State<'_, LinkManager>,
    config: LinkConfig,
) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("连线仅支持 Windows".into());
    }
    let mut inner = lock(&state.inner);
    if inner.running {
        return Err("连线已在进行中".into());
    }
    inner.stop.store(true, Ordering::SeqCst);
    let stop = Arc::new(AtomicBool::new(false));
    inner.stop = stop.clone();
    inner.running = true;
    inner.session += 1;
    inner.config = config;
    inner.reverse = false;
    inner.thinking = false;
    inner.board = None;
    inner.hwnd = None;
    inner.last_click = None;
    inner.last_click_move = None;
    inner.awaiting_ack = None;
    let session = inner.session;
    let shared = state.inner.clone();
    let wake = state.wake.clone();
    drop(inner);
    thread::spawn(move || run(app, shared, wake, stop, session));
    Ok(())
}

#[tauri::command]
pub fn link_stop(state: State<'_, LinkManager>) {
    state.stop();
}

#[tauri::command]
pub fn link_config(state: State<'_, LinkManager>, config: LinkConfig) {
    lock(&state.inner).config = config;
}

#[tauri::command]
pub fn link_update(
    state: State<'_, LinkManager>,
    fen: String,
    thinking: bool,
    watch: bool,
    robot_black: bool,
) -> Result<(), String> {
    let grid = fen_to_board(&fen).ok_or("bad_fen")?;
    let mut inner = lock(&state.inner);
    // 观战分析模式下前端棋盘可能是本地推演局面：实战盘面只由扫描结果维护
    // （走子时 flag 1 会自己更新 engine_board），不接收前端 FEN，
    // 否则推演着法会被当成「目标平台走棋」反向同步回来，推演随即被撤掉。
    if !watch {
        inner.engine_board = grid;
    }
    inner.thinking = thinking;
    inner.watch = watch;
    inner.robot_black = robot_black;
    inner.update_seq += 1;
    drop(inner);
    // 新局面（尤其是辅助走子放行后的走后盘面）立刻开扫，不等下一拍
    state.wake.notify_all();
    Ok(())
}

fn screen_point(board: BoardRect, origin: (i32, i32), x: i32, y: i32) -> (i32, i32) {
    let piece_w = board.w as f64 / (8.0 + PADDING * 2.0);
    let piece_h = board.h as f64 / (9.0 + PADDING * 2.0);
    (
        origin.0 + (board.x as f64 + piece_w * PADDING + x as f64 * piece_w) as i32,
        origin.1 + (board.y as f64 + piece_h * PADDING + y as f64 * piece_h) as i32,
    )
}

fn sleep_stop(stop: &AtomicBool, millis: u64) -> bool {
    thread::sleep(Duration::from_millis(millis));
    !stop.load(Ordering::SeqCst)
}

/// 是否允许点出这一手：
/// - 距上次点击不足「走法间隔」时不点（两次走子之间的最小间隔，用户可调）；
/// - 同一手棋在平台还没吃掉上一手时（保护窗口内）不重复点，避免平台把两下点击判成拖拽/连点。
fn click_ready(
    last_click: Option<Instant>,
    last_move: Option<(i32, i32, i32, i32)>,
    mv: (i32, i32, i32, i32),
    move_gap_ms: u64,
) -> bool {
    let Some(at) = last_click else {
        return true;
    };
    let elapsed = at.elapsed().as_millis();
    if elapsed < move_gap_ms as u128 {
        return false;
    }
    if last_move == Some(mv) && elapsed < REPEAT_CLICK_GUARD_MS {
        return false;
    }
    true
}

fn run(
    app: AppHandle,
    shared: Arc<Mutex<LinkState>>,
    wake: Arc<Condvar>,
    stop: Arc<AtomicBool>,
    session: u64,
) {
    emit_status(&app, "picking", "请点击目标窗口");
    let Some(hwnd) = win::pick_window(&stop) else {
        end_session(&app, &shared, session, None);
        return;
    };
    if !win::is_window(hwnd) {
        end_session(&app, &shared, session, Some("未找到目标窗口".into()));
        return;
    }
    if !update_session(&shared, session, |s| {
        s.hwnd = Some(hwnd);
        s.board = None;
    }) {
        return;
    }
    emit_status(&app, "scanning", "正在识别棋盘…");

    let mut timer2 = Timer::new(SCAN_TIMER_MS);
    let mut timer3 = Timer::new(INVALID_TIMER_MS);
    let mut timer5 = Timer::new(NEW_GAME_TIMER_MS);
    let mut round: u64 = 0;

    loop {
        if stop.load(Ordering::SeqCst) {
            return;
        }
        match find_board_position(&app, hwnd, &shared, session) {
            Ok(true) => {}
            Ok(false) => {
                if !sleep_stop(&stop, 1000) {
                    return;
                }
                continue;
            }
            Err(e) => {
                end_session(&app, &shared, session, Some(e));
                return;
            }
        }
        match init_chess_board(&app, hwnd, &shared, session) {
            Ok(true) => {}
            Ok(false) => {
                if !sleep_stop(&stop, 1000) {
                    return;
                }
                continue;
            }
            Err(e) => {
                end_session(&app, &shared, session, Some(e));
                return;
            }
        }

        let mut seen_seq = lock(&shared).update_seq;
        loop {
            // 等下一轮：前端写入新局面就立刻醒（辅助走子放行后不必干等扫描间隔），
            // 没有新数据才等满一个扫描周期。代数在同一把锁下比对，不会漏唤醒。
            {
                let inner = lock(&shared);
                if inner.session != session {
                    return;
                }
                let scan_time = inner.config.scan_time.max(1);
                let mut guard = inner;
                while guard.update_seq == seen_seq && !stop.load(Ordering::SeqCst) {
                    let (g, timeout) = wake
                        .wait_timeout(guard, Duration::from_millis(scan_time))
                        .unwrap_or_else(|e| e.into_inner());
                    guard = g;
                    if timeout.timed_out() {
                        break;
                    }
                }
            }
            if stop.load(Ordering::SeqCst) {
                return;
            }
            round += 1;
            let (config, thinking, watch, robot_black, engine_board, rect, seq) = {
                let inner = lock(&shared);
                if inner.session != session {
                    return;
                }
                (
                    inner.config.clone(),
                    inner.thinking,
                    inner.watch,
                    inner.robot_black,
                    inner.engine_board,
                    inner.board,
                    inner.update_seq,
                )
            };
            seen_seq = seq;
            let Some(rect) = rect else {
                break;
            };
            if thinking {
                continue;
            }

            let mut board1 = empty_grid();
            let mut board2: Grid;
            match read_board(&app, hwnd, rect) {
                Ok(Some(grid)) => {
                    if !validate_board(&grid) {
                        timer3.trigger(round);
                        continue;
                    }
                    board2 = grid;
                }
                Ok(None) => continue,
                Err(e) => {
                    end_session(&app, &shared, session, Some(e));
                    return;
                }
            }
            let Some(mut is_reverse) = reverse_board(&mut board2) else {
                continue;
            };
            if !update_session(&shared, session, |s| s.reverse = is_reverse) {
                return;
            }
            if same_grid(&board2, &engine_board) {
                let acked = {
                    let mut inner = lock(&shared);
                    if inner.session != session {
                        return;
                    }
                    inner.awaiting_ack.take()
                };
                if let Some(mv) = acked {
                    emit_synced(&app, mv);
                }
                continue;
            }

            let mut action = compare_board(
                &board2,
                &engine_board,
                robot_black,
                watch,
                &mut timer2,
                round,
            );
            if config.animation {
                if let Some(pending) = action.as_ref() {
                    if need_confirm(&board2, &engine_board, pending) {
                        let mut failed = false;
                        loop {
                            // 确认间隔现在独立生效（不再要求“混合识别”），
                            // 但仍留一个下限，避免填 0 时把扫描线程打成忙等。
                            let wait = config.animation_delay.max(CONFIRM_MIN_GAP_MS);
                            if !sleep_stop(&stop, wait) {
                                return;
                            }
                            if stop.load(Ordering::SeqCst) {
                                return;
                            }
                            std::mem::swap(&mut board1, &mut board2);
                            match read_board(&app, hwnd, rect) {
                                Ok(Some(grid)) if validate_board(&grid) => board2 = grid,
                                Ok(_) => {
                                    failed = true;
                                    break;
                                }
                                Err(e) => {
                                    end_session(&app, &shared, session, Some(e));
                                    return;
                                }
                            }
                            match reverse_board(&mut board2) {
                                Some(reverse) => {
                                    is_reverse = reverse;
                                    if !update_session(&shared, session, |s| s.reverse = reverse)
                                    {
                                        return;
                                    }
                                }
                                None => {
                                    failed = true;
                                    break;
                                }
                            }
                            if same_grid(&board1, &board2) {
                                break;
                            }
                        }
                        if failed {
                            continue;
                        }
                        action = compare_board(
                            &board2,
                            &engine_board,
                            robot_black,
                            watch,
                            &mut timer2,
                            round,
                        );
                    }
                }
            }
            if stop.load(Ordering::SeqCst) {
                return;
            }
            let Some(action) = action else {
                continue;
            };
            match action.flag {
                1 => {
                    if !update_session(&shared, session, |s| s.engine_board = board2) {
                        return;
                    }
                    emit_move(&app, &action);
                }
                2 => {
                    // 走法间隔（用户可调）之内不点下一手；同一手在平台还没吃掉之前也不重点。
                    let mv = (action.x1, action.y1, action.x2, action.y2);
                    let ready = {
                        let inner = lock(&shared);
                        if inner.session != session {
                            return;
                        }
                        click_ready(
                            inner.last_click,
                            inner.last_click_move,
                            mv,
                            config.move_delay,
                        )
                    };
                    if !ready {
                        continue;
                    }
                    let (mut x1, mut y1, mut x2, mut y2) = mv;
                    if is_reverse {
                        y1 = 9 - y1;
                        y2 = 9 - y2;
                        x1 = 8 - x1;
                        x2 = 8 - x2;
                    }
                    let Some((wx, wy, _, _)) = win::window_rect(hwnd) else {
                        break;
                    };
                    let p1 = screen_point(rect, (wx, wy), x1, y1);
                    let p2 = screen_point(rect, (wx, wy), x2, y2);
                    win::click(p1, p2, config.click_delay, INTER_CLICK_GAP_MS);
                    if !update_session(&shared, session, |s| {
                        s.last_click = Some(Instant::now());
                        s.last_click_move = Some(mv);
                        s.awaiting_ack = Some(mv);
                    }) {
                        return;
                    }
                }
                3 => break,
                4 => {
                    if timer5.trigger(round) {
                        break;
                    }
                }
                _ => {}
            }
        }
    }
}

fn end_session(
    app: &AppHandle,
    shared: &Arc<Mutex<LinkState>>,
    session: u64,
    error: Option<String>,
) {
    {
        let mut inner = lock(shared);
        if inner.session == session {
            inner.running = false;
            inner.hwnd = None;
            inner.board = None;
        }
    }
    if let Some(message) = error {
        emit_status(app, "error", &message);
    }
}

fn update_session(
    shared: &Arc<Mutex<LinkState>>,
    session: u64,
    f: impl FnOnce(&mut LinkState),
) -> bool {
    let mut inner = lock(shared);
    if inner.session != session {
        return false;
    }
    f(&mut inner);
    true
}

fn find_board_position(
    app: &AppHandle,
    hwnd: isize,
    shared: &Arc<Mutex<LinkState>>,
    session: u64,
) -> Result<bool, String> {
    let Some((wx, wy, ww, wh)) = win::window_rect(hwnd) else {
        return Ok(false);
    };
    let Some(img) = win::capture(wx, wy, ww, wh) else {
        return Ok(false);
    };
    let rect = app
        .state::<RecognitionManager>()
        .with_model(|model| model.find_board_rect(&img).map_err(|e| e.to_string()))?;
    let Some(rect) = rect else {
        return Ok(false);
    };
    let padded = pad_board_rect(rect, img.width(), img.height());
    if padded.w <= 0 || padded.h <= 0 {
        return Ok(false);
    }
    Ok(update_session(shared, session, |s| s.board = Some(padded)))
}

fn init_chess_board(
    app: &AppHandle,
    hwnd: isize,
    shared: &Arc<Mutex<LinkState>>,
    session: u64,
) -> Result<bool, String> {
    let Some(rect) = lock(shared).board else {
        return Ok(false);
    };
    let first = match read_board(app, hwnd, rect)? {
        Some(grid) if validate_board(&grid) => grid,
        _ => return Ok(false),
    };
    let mut second = match read_board(app, hwnd, rect)? {
        Some(grid) if validate_board(&grid) => grid,
        _ => return Ok(false),
    };
    if !same_grid(&first, &second) {
        return Ok(false);
    }
    let Some(is_reverse) = reverse_board(&mut second) else {
        return Ok(false);
    };
    let init_part = INIT_FEN.split(' ').next().unwrap_or(INIT_FEN);
    let mut red_go = !is_reverse || board_to_fen(&second, None) == init_part;
    if (red_go && is_jiang(&second, false)) || (!red_go && is_jiang(&second, true)) {
        red_go = !red_go;
    }
    let fen = board_to_fen(&second, Some(red_go));
    if !update_session(shared, session, |s| {
        s.reverse = is_reverse;
        s.engine_board = second;
    }) {
        return Ok(true);
    }
    emit_init(app, fen, is_reverse);
    emit_status(app, "linked", "已连接，等待走棋");
    Ok(true)
}

fn read_board(app: &AppHandle, hwnd: isize, rect: BoardRect) -> Result<Option<Grid>, String> {
    let Some((wx, wy, _, _)) = win::window_rect(hwnd) else {
        return Ok(None);
    };
    let Some(img) = win::capture(wx + rect.x, wy + rect.y, rect.w, rect.h) else {
        return Ok(None);
    };
    let recognized = app
        .state::<RecognitionManager>()
        .with_model(|model| model.recognize(&img).map_err(|e| e.to_string()))?;
    Ok(recognized.map(|r| r.grid))
}

fn pad_board_rect(pos: BoardRect, img_w: u32, img_h: u32) -> BoardRect {
    let piece_w = pos.w as f64 / 8.0;
    let piece_h = pos.h as f64 / 9.0;
    let mut x = pos.x - (piece_w * PADDING) as i32;
    if x < 0 {
        x = 0;
    }
    let mut y = pos.y - (piece_h * PADDING) as i32;
    if y < 0 {
        y = 0;
    }
    let mut w = pos.w + (piece_w * PADDING * 2.0) as i32;
    if x + w > img_w as i32 {
        w = img_w as i32 - x;
    }
    let mut h = pos.h + (piece_h * PADDING * 2.0) as i32;
    if y + h > img_h as i32 {
        h = img_h as i32 - y;
    }
    BoardRect { x, y, w, h }
}

fn same_grid(a: &Grid, b: &Grid) -> bool {
    a.iter().zip(b.iter()).all(|(ra, rb)| ra == rb)
}

/// 对应 `AbstractGraphLinker.reverse`：识别翻转棋盘并归一化，无将返回 None。
fn reverse_board(board: &mut Grid) -> Option<bool> {
    let mut row_red: i32 = -1;
    let mut row_black: i32 = -1;
    for (i, row) in board.iter().enumerate() {
        for j in 3..6 {
            match row[j] {
                'k' => row_black = i as i32,
                'K' => row_red = i as i32,
                _ => {}
            }
        }
    }
    if row_black == -1 && row_red == -1 {
        return None;
    }
    let is_reverse = (0..=2).contains(&row_red) || (7..=9).contains(&row_black);
    if is_reverse {
        for i in 0..5 {
            for j in 0..9 {
                let tmp = board[i][j];
                board[i][j] = board[9 - i][8 - j];
                board[9 - i][8 - j] = tmp;
            }
        }
    }
    Some(is_reverse)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Action {
    flag: u8,
    x1: i32,
    y1: i32,
    x2: i32,
    y2: i32,
}

impl Action {
    fn new(flag: u8) -> Self {
        Self {
            flag,
            x1: 0,
            y1: 0,
            x2: 0,
            y2: 0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Timer {
    version: u64,
    timestamp: Option<Instant>,
    millis: u64,
}

impl Timer {
    fn new(millis: u64) -> Self {
        Self {
            version: 0,
            timestamp: None,
            millis,
        }
    }

    fn trigger(&mut self, v: u64) -> bool {
        if v > self.version + 1 {
            self.version = v;
            self.timestamp = Some(Instant::now());
        } else if v == self.version + 1 {
            let elapsed = self
                .timestamp
                .map_or(true, |t| t.elapsed().as_millis() as u64 > self.millis);
            if elapsed {
                return true;
            }
            self.version = v;
        }
        false
    }
}

/// 对应 `AbstractGraphLinker.compareBoard`。
///
/// flag 1 对方已走棋；2 引擎已走棋；3 识别到新棋局；4 可能识别到新棋局。
fn compare_board(
    link: &Grid,
    engine: &Grid,
    robot_black: bool,
    analysis_mode: bool,
    timer2: &mut Timer,
    round: u64,
) -> Option<Action> {
    let mut diff1 = 0u32;
    let mut diff2 = 0u32;
    let mut diff3 = 0u32;
    let mut r3 = 0u32;
    let mut diff_list: Vec<(usize, usize)> = Vec::new();
    for i in 0..10 {
        for j in 0..9 {
            if link[i][j] != engine[i][j] {
                diff_list.push((i, j));
                if link[i][j] != EMPTY && engine[i][j] != EMPTY {
                    diff1 += 1;
                } else if link[i][j] != EMPTY && engine[i][j] == EMPTY {
                    diff2 += 1;
                } else {
                    diff3 += 1;
                    if is_red(engine[i][j]) == !robot_black {
                        r3 += 1;
                    }
                }
            }
        }
    }

    if diff1 >= 2 || (diff2 >= 2 && diff3 >= 2) {
        return Some(Action::new(3));
    }

    let mut action: Option<Action> = None;
    let mut flag: u8 = 0;
    let mut sum = 0u32;
    let mut from: Option<(usize, usize)> = None;
    let mut to: Option<(usize, usize)> = None;
    for i in 0..diff_list.len() {
        for j in (i + 1)..diff_list.len() {
            let p1 = diff_list[i];
            let p2 = diff_list[j];
            let mut f = false;
            if link[p1.0][p1.1] == engine[p2.0][p2.1] && link[p1.0][p1.1] != EMPTY {
                if link[p2.0][p2.1] == EMPTY && engine[p1.0][p1.1] == EMPTY {
                    if analysis_mode
                        || (robot_black && is_red(link[p1.0][p1.1]))
                        || (!robot_black && !is_red(link[p1.0][p1.1]))
                    {
                        flag = 1;
                        from = Some(p2);
                        to = Some(p1);
                        f = true;
                    } else if (robot_black && !is_red(link[p1.0][p1.1]))
                        || (!robot_black && is_red(link[p1.0][p1.1]))
                    {
                        flag = 2;
                        from = Some(p1);
                        to = Some(p2);
                        f = true;
                    }
                }
                if link[p2.0][p2.1] == EMPTY
                    && engine[p1.0][p1.1] != EMPTY
                    && is_red(link[p1.0][p1.1]) != is_red(engine[p1.0][p1.1])
                {
                    flag = 1;
                    from = Some(p2);
                    to = Some(p1);
                    f = true;
                }
                if !analysis_mode
                    && engine[p1.0][p1.1] == EMPTY
                    && link[p2.0][p2.1] != EMPTY
                    && is_red(engine[p2.0][p2.1]) != is_red(link[p2.0][p2.1])
                {
                    flag = 2;
                    from = Some(p1);
                    to = Some(p2);
                    f = true;
                }
            }
            if link[p2.0][p2.1] == engine[p1.0][p1.1] && link[p2.0][p2.1] != EMPTY {
                if link[p1.0][p1.1] == EMPTY && engine[p2.0][p2.1] == EMPTY {
                    if analysis_mode
                        || (robot_black && is_red(link[p2.0][p2.1]))
                        || (!robot_black && !is_red(link[p2.0][p2.1]))
                    {
                        flag = 1;
                        from = Some(p1);
                        to = Some(p2);
                        f = true;
                    } else if (robot_black && !is_red(link[p2.0][p2.1]))
                        || (!robot_black && is_red(link[p2.0][p2.1]))
                    {
                        flag = 2;
                        from = Some(p2);
                        to = Some(p1);
                        f = true;
                    }
                }
                if link[p1.0][p1.1] == EMPTY
                    && engine[p2.0][p2.1] != EMPTY
                    && is_red(link[p2.0][p2.1]) != is_red(engine[p2.0][p2.1])
                {
                    flag = 1;
                    from = Some(p1);
                    to = Some(p2);
                    f = true;
                }
                if !analysis_mode
                    && engine[p2.0][p2.1] == EMPTY
                    && link[p1.0][p1.1] != EMPTY
                    && is_red(engine[p1.0][p1.1]) != is_red(link[p1.0][p1.1])
                {
                    flag = 2;
                    from = Some(p2);
                    to = Some(p1);
                    f = true;
                }
            }
            if f {
                let (from, to) = (from.expect("from"), to.expect("to"));
                let reachable = if flag == 1 {
                    can_go(engine, point(from), point(to))
                } else {
                    can_go(link, point(from), point(to))
                };
                if reachable {
                    sum += 1;
                    action = Some(Action {
                        flag,
                        x1: from.1 as i32,
                        y1: from.0 as i32,
                        x2: to.1 as i32,
                        y2: to.0 as i32,
                    });
                }
            }
        }
    }

    if sum == 1 {
        return action;
    }

    let pattern = (diff1 == 1 && r3 == 0) || (diff1 == 0 && r3 == 1);
    if pattern && timer2.trigger(round) {
        // 混合识别模式下此处会临时切回 YOLO；M5b 仅 YOLO，无需处理。
    } else if diff1 + diff2 + diff3 > 2 {
        return Some(Action::new(4));
    }

    None
}

fn point(p: (usize, usize)) -> Point {
    Point {
        x: p.1 as i32,
        y: p.0 as i32,
    }
}

/// 对应 `AbstractGraphLinker.needConfirm`：吃子/滑动动画中间帧需二次确认。
fn need_confirm(link: &Grid, engine: &Grid, action: &Action) -> bool {
    if action.flag == 3 {
        return true;
    }
    if action.flag != 1 {
        return false;
    }
    let (ty, tx) = (action.y2 as usize, action.x2 as usize);
    let piece = link[ty][tx];
    if !matches!(piece, 'r' | 'R' | 'c' | 'C') || engine[ty][tx] != EMPTY {
        return false;
    }
    let (fy, fx) = (action.y1 as usize, action.x1 as usize);

    if piece == 'r' || piece == 'R' {
        let mut x: i32 = -1;
        let mut y: i32 = -1;
        if action.x1 == action.x2 {
            x = action.x1;
            if action.y2 > action.y1 {
                y = action.y2 + 1;
            } else {
                y = action.y2 - 1;
            }
        }
        if action.y1 == action.y2 {
            y = action.y1;
            if action.x2 > action.x1 {
                x = action.x2 + 1;
            } else {
                x = action.x2 - 1;
            }
        }
        if x < 0
            || x > 8
            || y < 0
            || y > 9
            || (engine[y as usize][x as usize] != EMPTY
                && is_red(engine[fy][fx]) == is_red(engine[y as usize][x as usize]))
        {
            return false;
        }
    }

    if piece == 'c' || piece == 'C' {
        if action.x1 == action.x2 {
            let x = action.x1;
            let (y, p) = if action.y2 > action.y1 {
                (action.y2 + 1, 1)
            } else {
                (action.y2 - 1, -1)
            };
            if y < 0 || y > 9 {
                return false;
            }
            if engine[y as usize][x as usize] != EMPTY {
                let mut i = y + p;
                while (0..=9).contains(&i) {
                    let c = engine[i as usize][x as usize];
                    if c != EMPTY && is_red(c) == is_red(engine[fy][fx]) {
                        return false;
                    } else if c != EMPTY && is_red(c) != is_red(engine[fy][fx]) {
                        return true;
                    }
                    i += p;
                }
                return false;
            }
        }
        if action.y1 == action.y2 {
            let y = action.y1;
            let (x, p) = if action.x2 > action.x1 {
                (action.x2 + 1, 1)
            } else {
                (action.x2 - 1, -1)
            };
            if x < 0 || x > 8 || y < 0 || y > 9 {
                return false;
            }
            if engine[y as usize][x as usize] != EMPTY {
                let mut j = x + p;
                while (0..=8).contains(&j) {
                    let c = engine[y as usize][j as usize];
                    if c != EMPTY && is_red(c) == is_red(engine[fy][fx]) {
                        return false;
                    } else if c != EMPTY && is_red(c) != is_red(engine[fy][fx]) {
                        return true;
                    }
                    j += p;
                }
                return false;
            }
        }
    }

    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_core::{init_board, try_move};

    /// `from`/`to` 为 (列, 行)。
    fn after(grid: &Grid, from: (i32, i32), to: (i32, i32)) -> Grid {
        let (next, _) = try_move(grid, Point::new(from.0, from.1), Point::new(to.0, to.1))
            .expect("legal move");
        next
    }

    #[test]
    fn detects_opponent_move() {
        // 引擎执红，对方黑马 (列7,行0) -> (列6,行2)。
        let engine = init_board();
        let link = after(&engine, (7, 0), (6, 2));
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, false, false, &mut timer, 1)
            .expect("opponent move detected");
        assert_eq!(action.flag, 1);
        assert_eq!((action.x1, action.y1, action.x2, action.y2), (7, 0, 6, 2));
    }

    #[test]
    fn detects_engine_move_for_red_robot() {
        // 引擎执红，红炮 (列7,行7) -> (列4,行7)，目标画面仍是旧局面。
        let engine = after(&init_board(), (7, 7), (4, 7));
        let link = init_board();
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, false, false, &mut timer, 1)
            .expect("engine move detected");
        assert_eq!(action.flag, 2);
        assert_eq!((action.x1, action.y1, action.x2, action.y2), (7, 7, 4, 7));
    }

    #[test]
    fn detects_engine_move_for_black_robot() {
        // 引擎执黑，黑马 (列7,行0) -> (列6,行2)，目标画面仍是旧局面。
        let engine = after(&init_board(), (7, 0), (6, 2));
        let link = init_board();
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, true, false, &mut timer, 1)
            .expect("engine move detected");
        assert_eq!(action.flag, 2);
        assert_eq!((action.x1, action.y1, action.x2, action.y2), (7, 0, 6, 2));
    }

    #[test]
    fn analysis_mode_treats_moves_as_opponent() {
        // 观战模式：目标平台先走，引擎盘面滞后，任何一方的走子都按 flag 1 同步。
        let link = after(&init_board(), (7, 7), (4, 7));
        let engine = init_board();
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, false, true, &mut timer, 1)
            .expect("watch move detected");
        assert_eq!(action.flag, 1);
        assert_eq!((action.x1, action.y1, action.x2, action.y2), (7, 7, 4, 7));
    }

    #[test]
    fn detects_capture_as_opponent_move() {
        // 红炮 (列7,行7) 隔黑卒吃黑马 (列7,行0)。
        let engine = init_board();
        let link = after(&engine, (7, 7), (7, 0));
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, false, false, &mut timer, 1)
            .expect("capture detected");
        assert_eq!(action.flag, 1);
        assert_eq!((action.x1, action.y1, action.x2, action.y2), (7, 7, 7, 0));
    }

    #[test]
    fn many_differences_require_reinit() {
        let engine = init_board();
        let mut link = init_board();
        link[0][0] = 'n';
        link[0][1] = 'r';
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, false, false, &mut timer, 1)
            .expect("flag 3");
        assert_eq!(action.flag, 3);
    }

    #[test]
    fn single_socket_difference_without_move_is_ignored() {
        let engine = init_board();
        let mut link = init_board();
        link[5][4] = 'n';
        let mut timer = Timer::new(SCAN_TIMER_MS);
        assert!(compare_board(&link, &engine, false, false, &mut timer, 1).is_none());
    }

    #[test]
    fn reverse_detects_and_flips_flipped_board() {
        let mut flipped = init_board();
        for i in 0..5 {
            for j in 0..9 {
                let tmp = flipped[i][j];
                flipped[i][j] = flipped[9 - i][8 - j];
                flipped[9 - i][8 - j] = tmp;
            }
        }
        let mut board = flipped;
        assert_eq!(reverse_board(&mut board), Some(true));
        assert_eq!(board, init_board());

        let mut normal = init_board();
        assert_eq!(reverse_board(&mut normal), Some(false));
        assert_eq!(normal, init_board());

        let mut empty = empty_grid();
        assert_eq!(reverse_board(&mut empty), None);
    }

    #[test]
    fn need_confirm_flags_rook_socket_and_capture() {
        // 黑车吃红子后，目标格后方出现己方棋子：疑似动画中间帧。
        let engine = init_board();
        let mut link = init_board();
        link[7][7] = EMPTY;
        link[7][4] = 'r';
        let action = Action {
            flag: 1,
            x1: 7,
            y1: 7,
            x2: 4,
            y2: 7,
        };
        assert!(need_confirm(&link, &engine, &action));

        // 目标格后方是引擎自己的棋子 -> 动画中间帧不成立。
        let mut engine = engine;
        engine[7][3] = 'R';
        assert!(!need_confirm(&link, &engine, &action));

        // flag 3 总是需要确认。
        assert!(need_confirm(&link, &engine, &Action::new(3)));
    }

    #[test]
    fn timer_matches_java_semantics() {
        let mut timer = Timer::new(0);
        assert!(timer.trigger(1));
        assert!(!timer.trigger(2));
        thread::sleep(Duration::from_millis(5));
        assert!(timer.trigger(3));
    }

    #[test]
    fn detects_engine_mate_move_for_black_robot() {
        // 引擎执黑：绝杀着法（黑车 列8行9 -> 列7行9）必须按 flag 2 上报，
        // 由后端点出到目标平台；传错 robot_black 会被误判成对方走子（flag 1）而点不出去。
        let link: Grid = fen_to_board("4k4/5r3/9/9/9/9/9/9/9/5K2r b - - 0 1").unwrap();
        let engine = after(&link, (8, 9), (7, 9));
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, true, false, &mut timer, 1)
            .expect("engine mate move detected");
        assert_eq!(action.flag, 2);
        assert_eq!((action.x1, action.y1, action.x2, action.y2), (8, 9, 7, 9));
    }

    #[test]
    fn detects_engine_mate_move_for_red_robot() {
        // 引擎执红：红车 列0行0 -> 列1行0 绝杀。
        let link: Grid = fen_to_board("R2k5/9/9/9/9/9/9/9/3R5/4K4 w - - 0 1").unwrap();
        let engine = after(&link, (0, 0), (1, 0));
        let mut timer = Timer::new(SCAN_TIMER_MS);
        let action = compare_board(&link, &engine, false, false, &mut timer, 1)
            .expect("engine mate move detected");
        assert_eq!(action.flag, 2);
        assert_eq!((action.x1, action.y1, action.x2, action.y2), (0, 0, 1, 0));
    }

    #[test]
    fn click_ready_honours_move_gap_and_repeat_guard() {
        let mv = (0, 0, 0, 2);
        let other = (0, 3, 0, 4);
        // 距上次点击还没到走法间隔：任何一手都不点
        assert!(!click_ready(Some(Instant::now()), Some(other), other, 300));
        let past_gap = Some(Instant::now().checked_sub(Duration::from_millis(350)).unwrap());
        // 间隔已到、换一手：可以点
        assert!(click_ready(past_gap, None, mv, 300));
        // 间隔已到但仍是同一手、还在保护窗口内：不重复点
        assert!(!click_ready(past_gap, Some(mv), mv, 300));
        // 间隔和保护窗口都过了：允许重试
        let settled = Some(Instant::now().checked_sub(Duration::from_millis(2000)).unwrap());
        assert!(click_ready(settled, Some(mv), mv, 300));
    }

    #[test]
    fn default_link_config_timing() {
        let c = LinkConfig::default();
        assert_eq!(c.scan_time, 10);
        assert_eq!(c.click_delay, 10);
        assert_eq!(c.move_delay, 10);
        assert_eq!(c.animation_delay, 10);
    }

    #[test]
    fn pad_board_rect_clamps_to_image() {
        let padded = pad_board_rect(
            BoardRect {
                x: 10,
                y: 20,
                w: 720,
                h: 810,
            },
            1200,
            900,
        );
        assert!(padded.x >= 0 && padded.y >= 0);
        assert!(padded.x + padded.w <= 1200);
        assert!(padded.y + padded.h <= 900);
    }
}
