use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use xq_core::{board_to_fen, fen_to_board, step_for_board, translate, try_move, MoveError};
use xq_formats::manual::{
    build_linear, parse_import_text, read_import_file, read_pgn, save_cbr, save_pgn, save_txq,
    save_xqf, ChessManual, ImportedGame,
};

use crate::commands::GameState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualNode {
    id: i32,
    score: Option<i32>,
    mv: String,
    cn: Option<String>,
    remark: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualView {
    path: String,
    name: Option<String>,
    date: Option<String>,
    city: Option<String>,
    red: Option<String>,
    black: Option<String>,
    fen: String,
    nodes: Vec<ManualNode>,
}

fn main_line(cm: &ChessManual) -> Result<Vec<ManualNode>, String> {
    let mut out = Vec::new();
    let mut cur = &cm.head;
    while let Some(child) = cur.children.get(cur.next) {
        let mv = child.mv.clone().unwrap_or_default();
        if mv.is_empty() || step_for_board(&mv).is_none() {
            return Err("unparsed_moves".into());
        }
        out.push(ManualNode {
            id: child.id,
            score: child.score,
            mv,
            cn: child.cn.clone(),
            remark: child.remark.clone(),
        });
        cur = child;
    }
    Ok(out)
}

#[tauri::command]
pub fn manual_open(path: String) -> Result<ManualView, String> {
    let cm = read_pgn(Path::new(&path))?;
    let nodes = main_line(&cm)?;
    Ok(ManualView {
        path,
        name: cm.name,
        date: cm.date,
        city: cm.city,
        red: cm.red,
        black: cm.black,
        fen: cm.fen,
        nodes,
    })
}

#[tauri::command]
pub fn manual_position(fen: String, moves: Vec<String>) -> Result<GameState, String> {
    let mut grid = fen_to_board(&fen).ok_or("bad_fen")?;
    let mut red_go = match fen.split_whitespace().nth(1) {
        Some("b") => false,
        _ => true,
    };
    for mv in &moves {
        let step = step_for_board(mv).ok_or("bad_move")?;
        let (next, _) = try_move(&grid, step.start, step.end).map_err(|e| match e {
            MoveError::Illegal => "illegal",
            MoveError::SelfCheck => "self_check",
        })?;
        grid = next;
        red_go = !red_go;
    }
    Ok(GameState::from_grid(&grid, red_go))
}

/// 统计「最终局面」（棋盘布局 + 行棋方）在这一局里出现过几次（含最后一次）。
/// 前端用它判断引擎着法会不会让同一局面第三次出现（三次重复），从而自动换着。
#[tauri::command]
pub fn manual_repetition(fen: String, moves: Vec<String>) -> Result<u32, String> {
    let mut grid = fen_to_board(&fen).ok_or("bad_fen")?;
    let mut red_go = match fen.split_whitespace().nth(1) {
        Some("b") => false,
        _ => true,
    };
    let mut counts: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
    let key = |g: &xq_core::Grid, red: bool| board_to_fen(g, Some(red));
    *counts.entry(key(&grid, red_go)).or_insert(0) += 1;
    for mv in &moves {
        let step = step_for_board(mv).ok_or("bad_move")?;
        let (next, _) = try_move(&grid, step.start, step.end).map_err(|e| match e {
            MoveError::Illegal => "illegal",
            MoveError::SelfCheck => "self_check",
        })?;
        grid = next;
        red_go = !red_go;
        *counts.entry(key(&grid, red_go)).or_insert(0) += 1;
    }
    Ok(counts.get(&key(&grid, red_go)).copied().unwrap_or(1))
}

#[tauri::command]
pub fn manual_save(fen: String, moves: Vec<String>, path: String) -> Result<usize, String> {
    let cm = build_linear(&fen, &moves)?;
    save_pgn(&cm, Path::new(&path))?;
    Ok(moves.len())
}

/// 按扩展名导出棋谱：支持 PGN / TXQ / XQF / CBR；其余格式返回明确错误。
#[tauri::command]
pub fn manual_save_as(fen: String, moves: Vec<String>, path: String) -> Result<usize, String> {
    let cm = build_linear(&fen, &moves)?;
    let lower = path.to_lowercase();
    let target = Path::new(&path);
    match lower.rsplit('.').next().unwrap_or("") {
        "pgn" => save_pgn(&cm, target),
        "txq" => save_txq(&cm, target),
        "xqf" => save_xqf(&cm, target),
        "cbr" => save_cbr(&cm, target),
        other => Err(format!("unsupported_format:{other}")),
    }?;
    Ok(moves.len())
}

/// 导入结果：起始 FEN、引擎坐标主链着法、可选标题。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    fen: String,
    moves: Vec<String>,
    name: Option<String>,
}

impl From<ImportedGame> for ImportResult {
    fn from(g: ImportedGame) -> Self {
        Self {
            fen: g.fen,
            moves: g.moves,
            name: g.name,
        }
    }
}

/// 从棋谱文件导入：PGN / TXQ / XQF / CBR。
#[tauri::command]
pub fn manual_import_file(path: String) -> Result<ImportResult, String> {
    let game = read_import_file(Path::new(&path))?;
    Ok(game.into())
}

/// 从粘贴文本导入：自动识别 FEN / FEN+着法 / 东萍片段 / 中文记谱 / PGN。
#[tauri::command]
pub fn manual_import_text(text: String) -> Result<ImportResult, String> {
    let game = parse_import_text(&text)?;
    Ok(game.into())
}

/// 为对局历史生成逐步中文记谱，供棋谱面板显示。
#[tauri::command]
pub fn manual_annotate(fen: String, moves: Vec<String>) -> Result<Vec<String>, String> {
    if moves.is_empty() {
        return Ok(Vec::new());
    }
    let cm = build_linear(&fen, &moves)?;
    let mut out = Vec::with_capacity(moves.len());
    let mut cur = &cm.head;
    while let Some(child) = cur.children.get(cur.next) {
        out.push(child.cn.clone().unwrap_or_default());
        cur = child;
    }
    Ok(out)
}

/// 导出棋谱文本：`fen` 为起始局面 FEN，`moves` 为引擎坐标着法序列。
///
/// 返回三类可复制/可分享的文本：
/// - `text`：按回合编号的中文记谱（红方奇数步、黑方偶数步）；
/// - `fenMoves`：起始 FEN 后接空格分隔的引擎坐标着法；
/// - `dongping`：东萍象棋网可识别的局面片段（FEN 与着法以 `#` 分隔）；
/// - `currentFen`：走完当前序列后的局面 FEN（供「局面链接」使用）；
/// - `frames`：逐步局面网格（含初始空步），供前端绘制图片/动图帧。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualExport {
    text: String,
    fen_moves: String,
    dongping: String,
    current_fen: String,
    frames: Vec<Vec<String>>,
}

#[tauri::command]
pub fn manual_export(fen: String, moves: Vec<String>) -> Result<ManualExport, String> {
    let mut grid = fen_to_board(&fen).ok_or("bad_fen")?;
    let mut cn: Vec<String> = Vec::with_capacity(moves.len());
    let mut red_go = !matches!(fen.split_whitespace().nth(1), Some("b"));
    let mut frames: Vec<Vec<String>> = Vec::with_capacity(moves.len() + 1);
    frames.push(grid.iter().map(|row| row.iter().collect()).collect());
    for mv in &moves {
        let step = step_for_board(mv).ok_or("bad_move")?;
        let name = translate(&grid, mv, false);
        let (next, _) = try_move(&grid, step.start, step.end).map_err(|e| match e {
            MoveError::Illegal => "illegal",
            MoveError::SelfCheck => "self_check",
        })?;
        grid = next;
        red_go = !red_go;
        cn.push(name);
        frames.push(grid.iter().map(|row| row.iter().collect()).collect());
    }

    // 中文记谱按回合换行：红方记步号，黑方与之同行。
    let mut text = String::new();
    let mut i = 0;
    while i < cn.len() {
        let round = i / 2 + 1;
        text.push_str(&format!("{}. ", round));
        text.push_str(&cn[i]);
        if let Some(black) = cn.get(i + 1) {
            text.push(' ');
            text.push_str(black);
        }
        text.push('\n');
        i += 2;
    }

    let fen_moves = if moves.is_empty() {
        fen.clone()
    } else {
        format!("{} {}", fen, moves.join(" "))
    };

    // 东萍片段：起始 FEN + 逐步坐标着法，以 `#` 分隔（东萍老站格式）。
    let dongping = if moves.is_empty() {
        fen.clone()
    } else {
        format!("{}#{}", fen, moves.join("-"))
    };

    // 中国象棋 FEN 只需局面与行棋方；去掉棋盘内核附带、国际象棋风格的 " - - 0 1"。
    let current_fen = board_to_fen(&grid, Some(red_go))
        .split_whitespace()
        .take(2)
        .collect::<Vec<_>>()
        .join(" ");

    Ok(ManualExport {
        text,
        fen_moves,
        dongping,
        current_fen,
        frames,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_core::INIT_FEN;

    fn fixture(name: &str) -> String {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../crates/xq-formats/tests/fixtures/manual")
            .join(name)
            .to_string_lossy()
            .into_owned()
    }

    #[test]
    fn open_returns_main_line_with_metadata_and_remarks() {
        let view = manual_open(fixture("cn-utf8.pgn")).unwrap();
        assert_eq!(view.name.as_deref(), Some("测试对局"));
        assert_eq!(view.red.as_deref(), Some("甲"));
        assert_eq!(view.black.as_deref(), Some("乙"));
        assert_eq!(view.fen, INIT_FEN);
        let mv: Vec<&str> = view.nodes.iter().map(|n| n.mv.as_str()).collect();
        assert_eq!(mv, ["h2e2", "h9g7", "h0g2", "i9h9", "i0h0"]);
        let cn: Vec<&str> = view
            .nodes
            .iter()
            .map(|n| n.cn.as_deref().unwrap_or(""))
            .collect();
        assert_eq!(cn[0], "炮二平五");
        assert_eq!(cn[4], "车一平二");
        assert_eq!(view.nodes[0].remark.as_deref(), Some("中炮"));
        assert_eq!(view.nodes[4].remark.as_deref(), Some("收官"));
    }

    #[test]
    fn open_rejects_pgn_with_unparsed_main_line() {
        assert_eq!(
            manual_open(fixture("utf8-bom.pgn")).unwrap_err(),
            "unparsed_moves"
        );
    }

    #[test]
    fn position_starts_from_default_fen() {
        let state = manual_position(INIT_FEN.into(), vec!["h2e2".into()]).unwrap();
        assert!(!state.red_go);
        assert_eq!(state.rows[7], " C  C    ");
        assert_eq!(
            state.fen,
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1"
        );
    }

    #[test]
    fn position_respects_black_to_move_fen() {
        let view = manual_open(fixture("cn-black.pgn")).unwrap();
        let moves: Vec<String> = view.nodes.iter().map(|n| n.mv.clone()).collect();
        let state = manual_position(view.fen.clone(), moves).unwrap();
        assert!(!state.red_go);
    }

    #[test]
    fn position_rejects_illegal_move() {
        assert_eq!(
            manual_position(INIT_FEN.into(), vec!["b0b1".into()]).unwrap_err(),
            "illegal"
        );
        let fen = "4k4/9/9/9/9/4R4/9/9/9/4K4 w - - 0 1";
        assert_eq!(
            manual_position(fen.into(), vec!["e4d4".into()]).unwrap_err(),
            "self_check"
        );
    }

    #[test]
    fn repetition_counts_same_position() {
        let cycle = ["h2e2", "h9g7", "e2h2", "g7h9"];
        let one: Vec<String> = cycle.iter().map(|s| s.to_string()).collect();
        let two: Vec<String> = cycle
            .iter()
            .chain(cycle.iter())
            .map(|s| s.to_string())
            .collect();
        // 起始局面算一次；走完一个循环回到原局面是第二次；两个循环第三次。
        assert_eq!(manual_repetition(INIT_FEN.into(), vec![]).unwrap(), 1);
        assert_eq!(manual_repetition(INIT_FEN.into(), one.clone()).unwrap(), 2);
        assert_eq!(manual_repetition(INIT_FEN.into(), two).unwrap(), 3);
        // 普通着法不重复
        assert_eq!(
            manual_repetition(INIT_FEN.into(), vec!["h2e2".into()]).unwrap(),
            1
        );
    }

    #[test]
    fn repetition_rejects_illegal_move() {
        assert_eq!(
            manual_repetition(INIT_FEN.into(), vec!["b0b1".into()]).unwrap_err(),
            "illegal"
        );
    }

    #[test]
    fn save_writes_pgn_that_reads_back() {
        let path = std::env::temp_dir().join(format!("tchess-manual-{}.pgn", std::process::id()));
        let p = path.to_string_lossy().into_owned();
        let moves = vec!["h2e2".to_string(), "h9g7".to_string()];
        assert_eq!(manual_save(INIT_FEN.into(), moves, p.clone()).unwrap(), 2);
        let view = manual_open(p).unwrap();
        assert_eq!(view.fen, INIT_FEN);
        assert_eq!(view.nodes.len(), 2);
        assert_eq!(view.nodes[0].cn.as_deref(), Some("炮二平五"));
        assert_eq!(view.nodes[1].mv, "h9g7");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn annotate_returns_chinese_notation_per_move() {
        let cn = manual_annotate(INIT_FEN.into(), vec!["h2e2".into(), "h9g7".into()]).unwrap();
        assert_eq!(cn, ["炮二平五", "马８进７"]);
    }

    #[test]
    fn annotate_handles_black_to_move_and_empty_history() {
        let fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1";
        let cn = manual_annotate(fen.into(), vec!["h9g7".into()]).unwrap();
        assert_eq!(cn, ["马８进７"]);
        assert!(manual_annotate(String::new(), vec![]).unwrap().is_empty());
    }

    #[test]
    fn annotate_rejects_illegal_move() {
        assert_eq!(
            manual_annotate(INIT_FEN.into(), vec!["b0b1".into()]).unwrap_err(),
            "illegal"
        );
    }

    #[test]
    fn export_current_fen_has_no_chess_style_suffix() {
        let out = manual_export(INIT_FEN.into(), vec![]).unwrap();
        assert_eq!(
            out.current_fen,
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w"
        );
        assert!(!out.current_fen.contains("- - 0 1"));
    }
}

// —— 图片 / 动图导出：在 Rust 侧把逐步局面绘成 PNG / GIF ——

const PIECE: f32 = 72.0;
const PADDING: f32 = PIECE / 6.0;
const POS: f32 = PADDING + PIECE / 2.0;
const BOARD_W: f32 = 2.0 * PADDING + PIECE * 9.0;
const BOARD_H: f32 = 2.0 * PADDING + PIECE * 10.0;

const PIECE_FILES: &[(&str, &str)] = &[
    ("r", "chariot"),
    ("n", "horse"),
    ("b", "elephant"),
    ("a", "advisor"),
    ("k", "king"),
    ("c", "cannon"),
    ("p", "pawn"),
    ("R", "chariot"),
    ("N", "horse"),
    ("B", "elephant"),
    ("A", "advisor"),
    ("K", "king"),
    ("C", "cannon"),
    ("P", "pawn"),
];

/// 棋子字符 → 贴图索引：0..6 为红方（車馬象士將炮兵），7..13 为黑方。
fn piece_index(ch: char) -> Option<usize> {
    let letter = ch.to_ascii_lowercase();
    let idx = match letter {
        'r' => 0,
        'n' => 1,
        'b' => 2,
        'a' => 3,
        'k' => 4,
        'c' => 5,
        'p' => 6,
        _ => return None,
    };
    Some(if ch.is_ascii_uppercase() {
        idx
    } else {
        idx + 7
    })
}

/// 定位一套棋子皮肤的目录：优先用设置里选中的那套，找不到就用第一套可用的。
fn piece_skin_dir(app: &AppHandle, skin: Option<&str>) -> Option<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        roots.push(dir.join("skins").join("piece"));
    }
    let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");
    roots.push(dev_root.join("resources/skins/piece"));
    if let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(PathBuf::from))
    {
        roots.push(dir.join("skins").join("piece"));
    }

    for root in roots {
        if let Some(id) = skin {
            let dir = root.join(id);
            if dir.join("wk.webp").exists() {
                return Some(dir);
            }
        }
        let mut dirs: Vec<PathBuf> = std::fs::read_dir(&root)
            .ok()
            .map(|rd| {
                rd.filter_map(|e| e.ok().map(|e| e.path()))
                    .filter(|p| p.join("wk.webp").exists())
                    .collect()
            })
            .unwrap_or_default();
        dirs.sort();
        if let Some(dir) = dirs.into_iter().next() {
            return Some(dir);
        }
    }
    None
}

struct PieceSprite {
    img: image::RgbaImage,
}

fn load_pieces(app: &AppHandle, skin: Option<&str>) -> Vec<Option<PieceSprite>> {
    let Some(dir) = piece_skin_dir(app, skin) else {
        return (0..14).map(|_| None).collect();
    };
    PIECE_FILES
        .iter()
        .map(|(ch, _)| {
            let side = if ch
                .chars()
                .next()
                .map(|c| c.is_ascii_uppercase())
                .unwrap_or(false)
            {
                "w"
            } else {
                "b"
            };
            let letter = ch.to_ascii_lowercase();
            let path = dir.join(format!("{}{}.webp", side, letter));
            if !path.exists() {
                return None;
            }
            let img = image::open(&path).ok()?.into_rgba8();
            Some(PieceSprite { img })
        })
        .collect()
}

fn fill_wood(canvas: &mut image::RgbaImage) {
    let w = canvas.width() as f32;
    let h = canvas.height() as f32;
    // 基础暖色木纹底（简化版：三段渐变 + 外框），与前端默认棋盘同色系。
    for y in 0..canvas.height() {
        let t = y as f32 / h;
        let (r, g, b) = if t < 0.45 {
            (240u8, 213u8, 160u8)
        } else {
            (227u8, 189u8, 130u8)
        };
        for x in 0..canvas.width() {
            canvas.put_pixel(x, y, image::Rgba([r, g, b, 255]));
        }
    }
    let fw = 10u32;
    let frame = image::Rgba([177, 127, 62, 255]);
    for i in 0..fw {
        for x in 0..w as u32 {
            canvas.put_pixel(x, i, frame);
            canvas.put_pixel(x, h as u32 - 1 - i, frame);
        }
        for y in 0..h as u32 {
            canvas.put_pixel(i, y, frame);
            canvas.put_pixel(w as u32 - 1 - i, y, frame);
        }
    }
}

fn draw_lines(canvas: &mut image::RgbaImage) {
    let line = image::Rgba([111, 90, 64, 204]);
    let put = |c: &mut image::RgbaImage, x: u32, y: u32| {
        if x < c.width() && y < c.height() {
            c.put_pixel(x, y, line);
        }
    };
    // 外框
    for i in 0..=8 {
        let x = (POS + PIECE * i as f32).round() as u32;
        for y in (POS.round() as u32)..=(POS + PIECE * 9.0).round() as u32 {
            put(canvas, x, y);
        }
    }
    for i in 0..=9 {
        let y = (POS + PIECE * i as f32).round() as u32;
        for x in (POS.round() as u32)..=(POS + PIECE * 8.0).round() as u32 {
            put(canvas, x, y);
        }
    }
}

fn draw_frame(rows: &[String], sprites: &[Option<PieceSprite>], scale: u32) -> image::RgbaImage {
    let w = (BOARD_W * scale as f32).round() as u32;
    let h = (BOARD_H * scale as f32).round() as u32;
    let mut canvas = image::RgbaImage::new(w, h);
    fill_wood(&mut canvas);
    draw_lines(&mut canvas);

    let size = (PIECE * 0.92 * scale as f32).round() as u32;
    for row in 0..10 {
        let line = rows.get(row).map(|s| s.as_str()).unwrap_or("");
        for col in 0..9 {
            let ch = line.chars().nth(col).unwrap_or(' ');
            let Some(idx) = piece_index(ch) else {
                continue;
            };
            let Some(sprite) = &sprites[idx] else {
                continue;
            };
            let cx = (POS + PIECE * col as f32) * scale as f32;
            let cy = (POS + PIECE * row as f32) * scale as f32;
            let resized = image::imageops::resize(
                &sprite.img,
                size,
                size,
                image::imageops::FilterType::Lanczos3,
            );
            let dx = (cx - size as f32 / 2.0).round() as u32;
            let dy = (cy - size as f32 / 2.0).round() as u32;
            image::imageops::overlay(
                &mut canvas,
                &resized,
                dx.min(w.saturating_sub(size)) as i64,
                dy.min(h.saturating_sub(size)) as i64,
            );
        }
    }
    canvas
}

/// 导出当前局面为 PNG，返回写入后的绝对路径。
#[tauri::command]
pub fn export_png(
    app: AppHandle,
    rows: Vec<String>,
    path: String,
    scale: Option<u32>,
    piece_skin: Option<String>,
) -> Result<String, String> {
    let scale = scale.unwrap_or(2).clamp(1, 4);
    let sprites = load_pieces(&app, piece_skin.as_deref());
    let frame = draw_frame(&rows, &sprites, scale);
    let out = Path::new(&path);
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    frame.save(out).map_err(|e| e.to_string())?;
    Ok(path)
}

/// 导出逐步对局为 GIF 动图，返回写入后的绝对路径。
#[tauri::command]
pub fn export_gif(
    app: AppHandle,
    frames: Vec<Vec<String>>,
    path: String,
    delay_ms: Option<u32>,
    scale: Option<u32>,
    piece_skin: Option<String>,
) -> Result<String, String> {
    let scale = scale.unwrap_or(2).clamp(1, 4);
    let delay = delay_ms.unwrap_or(600).clamp(80, 5000);
    if frames.is_empty() {
        return Err("没有可导出的着法".into());
    }
    let sprites = load_pieces(&app, piece_skin.as_deref());
    let file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut encoder = image::codecs::gif::GifEncoder::new_with_speed(file, 20);
    encoder
        .set_repeat(image::codecs::gif::Repeat::Infinite)
        .map_err(|e| e.to_string())?;
    for rows in &frames {
        let frame = draw_frame(rows, &sprites, scale);
        encoder
            .encode_frame(image::Frame::from_parts(
                frame,
                0,
                0,
                image::Delay::from_numer_denom_ms(delay, 1000),
            ))
            .map_err(|e| e.to_string())?;
    }
    Ok(path)
}
