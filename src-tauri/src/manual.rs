use std::path::Path;

use serde::Serialize;
use xq_core::{fen_to_board, step_for_board, try_move, MoveError};
use xq_formats::manual::{build_linear, read_pgn, save_pgn, ChessManual};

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

#[tauri::command]
pub fn manual_save(fen: String, moves: Vec<String>, path: String) -> Result<usize, String> {
    let cm = build_linear(&fen, &moves)?;
    save_pgn(&cm, Path::new(&path))?;
    Ok(moves.len())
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
        let cn: Vec<&str> = view.nodes.iter().map(|n| n.cn.as_deref().unwrap_or("")).collect();
        assert_eq!(cn[0], "炮二平五");
        assert_eq!(cn[4], "车一平二");
        assert_eq!(view.nodes[0].remark.as_deref(), Some("中炮"));
        assert_eq!(view.nodes[4].remark.as_deref(), Some("收官"));
    }

    #[test]
    fn open_rejects_pgn_with_unparsed_main_line() {
        assert_eq!(manual_open(fixture("utf8-bom.pgn")).unwrap_err(), "unparsed_moves");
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
}
