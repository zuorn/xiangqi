//! 导入解析：把文件 / 粘贴文本统一还原为「起始 FEN + 引擎坐标着法序列」。
//!
//! - 文件：PGN、TXQ、XQF、CBR 二进制读回。
//! - 文本：PGN、FEN 局面、FEN + 空格分隔着法、东萍片段（`FEN#着法-着法`）、
//!   纯中文记谱（如「炮二平五 马8进7」）。

use std::path::Path;

use xq_core::{
    cn_to_step, fen_to_board, step_for_board, step_for_engine, try_move, INIT_FEN, MoveError,
};

use super::{ChessManual, ManualRecord, parse_pgn_text, read_cbr, read_pgn, read_txq, read_xqf};
/// 导入结果：起始局面 FEN、主链引擎坐标着法、可选标题。
#[derive(Clone, Debug, PartialEq)]
pub struct ImportedGame {
    pub fen: String,
    pub moves: Vec<String>,
    pub name: Option<String>,
}

fn main_line_moves(cm: &ChessManual) -> Vec<String> {
    let mut moves = Vec::new();
    let mut cur = &cm.head;
    while let Some(child) = cur.children.get(cur.next) {
        if let Some(mv) = child.mv.as_deref() {
            if !mv.is_empty() {
                moves.push(mv.to_string());
            }
        }
        cur = child;
    }
    moves
}

/// 读取棋谱文件并还原主链。按扩展名分派；未识别格式返回明确错误。
pub fn read_import_file(path: &Path) -> Result<ImportedGame, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let cm = match ext.as_str() {
        "pgn" => read_pgn(path)?,
        "txq" => read_txq(path)?,
        "xqf" => read_xqf(path)?,
        "cbr" => read_cbr(path)?,
        other => return Err(format!("unsupported_format:{other}")),
    };
    let moves = main_line_moves(&cm);
    Ok(ImportedGame {
        fen: cm.fen,
        moves,
        name: cm.name,
    })
}

/// 解析粘贴文本，自动识别 FEN / FEN+着法 / 东萍片段 / 纯中文记谱。
pub fn parse_import_text(raw: &str) -> Result<ImportedGame, String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err("empty_text".into());
    }

    // 整段先按 PGN 尝试（含标签、回合号、ICCS / 中文记谱），命中着法即采用。
    let pgn = parse_pgn_text(text);
    let pgn_moves = main_line_moves(&pgn);
    if !pgn_moves.is_empty() {
        return Ok(ImportedGame {
            fen: pgn.fen,
            moves: pgn_moves,
            name: pgn.name,
        });
    }

    // 东萍片段：`FEN#着法-着法-...`。
    if let Some((fen, rest)) = text.split_once('#') {
        let fen = fen.trim();
        if fen_to_board(fen).is_none() {
            return Err("bad_fen".into());
        }
        let moves: Vec<String> = rest
            .split(|c: char| c == '-' || c == ' ' || c == ',' || c == '，')
            .filter(|s| !s.is_empty())
            .map(|s| s.trim().to_string())
            .collect();
        let moves = resolve_moves(fen, &moves)?;
        return Ok(ImportedGame {
            fen: fen.to_string(),
            moves,
            name: None,
        });
    }

    // 按空白切分：首段若是 FEN 则作为起始局面，其余为着法。
    let tokens: Vec<&str> = text.split_whitespace().collect();
    let first = tokens.first().copied().unwrap_or("");
    if tokens.len() > 1 && fen_to_board(first).is_some() {
        let fen = first;
        let rest: Vec<String> = tokens[1..].iter().map(|s| s.to_string()).collect();
        let moves = resolve_moves(fen, &rest)?;
        return Ok(ImportedGame {
            fen: fen.to_string(),
            moves,
            name: None,
        });
    }

    // 单段且本身是 FEN：只导入局面，不着法。
    if fen_to_board(first).is_some() {
        return Ok(ImportedGame {
            fen: first.to_string(),
            moves: Vec::new(),
            name: None,
        });
    }

    // 其余按纯着法文本尝试：ICCS 坐标或中文记谱，起始用初始局面。
    let tokens: Vec<String> = text
        .split(|c: char| c.is_whitespace() || c == ',' || c == '，' || c == ';')
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .collect();
    if tokens.is_empty() {
        return Err("unparsed_text".into());
    }
    let moves = resolve_moves(INIT_FEN, &tokens)?;
    Ok(ImportedGame {
        fen: INIT_FEN.to_string(),
        moves,
        name: None,
    })
}

/// 把混合着法序列（ICCS 坐标或中文记谱）在给定起始局面上逐步落成引擎坐标。
fn resolve_moves(fen: &str, tokens: &[String]) -> Result<Vec<String>, String> {
    let mut grid = fen_to_board(fen).ok_or("bad_fen")?;
    let mut out = Vec::with_capacity(tokens.len());
    for token in tokens {
        let mv = resolve_one(&grid, token)?;
        let step = step_for_board(&mv).ok_or("bad_move")?;
        let (next, _) = try_move(&grid, step.start, step.end).map_err(|e| match e {
            MoveError::Illegal => "illegal",
            MoveError::SelfCheck => "self_check",
        })?;
        grid = next;
        out.push(mv);
    }
    Ok(out)
}

/// 单个着法：优先按 ICCS 坐标，否则按中文记谱反解。
fn resolve_one(grid: &xq_core::Grid, token: &str) -> Result<String, String> {
    let t = token.trim();
    if t.is_empty() {
        return Err("bad_move".into());
    }
    if step_for_board(t).is_some() {
        return Ok(t.to_ascii_lowercase());
    }
    let step = cn_to_step(grid, t).ok_or("bad_move")?;
    Ok(step_for_engine(step))
}

/// 由导入结果构建线性棋谱（供需要树结构的复用场景）。
pub fn imported_to_manual(game: &ImportedGame) -> Result<ChessManual, String> {
    let mut cm = ChessManual::new(&game.fen);
    cm.name = game.name.clone();
    let mut grid = fen_to_board(&game.fen).ok_or("bad_fen")?;
    let mut parent_idx: Option<usize> = None;
    for (i, mv) in game.moves.iter().enumerate() {
        let step = step_for_board(mv).ok_or("bad_move")?;
        let cn = xq_core::translate(&grid, mv, false);
        let (next, _) = try_move(&grid, step.start, step.end).map_err(|e| match e {
            MoveError::Illegal => "illegal",
            MoveError::SelfCheck => "self_check",
        })?;
        grid = next;
        let rec = ManualRecord::new(i as i32 + 1, Some(mv), Some(&cn));
        match parent_idx {
            Some(p) => cm.head.children[p].children.push(rec),
            None => cm.head.children.push(rec),
        }
        let new_idx = match parent_idx {
            Some(p) => cm.head.children[p].children.len() - 1,
            None => cm.head.children.len() - 1,
        };
        parent_idx = Some(new_idx);
    }
    Ok(cm)
}

#[cfg(test)]
mod tests {
    use super::*;

    const INIT: &str =
        "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

    #[test]
    fn parses_plain_chinese_line_from_init() {
        let game = parse_import_text("炮二平五 马8进7").unwrap();
        assert_eq!(game.fen, INIT);
        assert_eq!(game.moves, vec!["h2e2".to_string(), "h9g7".to_string()]);
    }

    #[test]
    fn parses_fen_plus_iccs_moves() {
        let game = parse_import_text(&format!("{INIT} h2e2 h9g7")).unwrap();
        assert_eq!(game.fen, INIT);
        assert_eq!(game.moves, vec!["h2e2".to_string(), "h9g7".to_string()]);
    }

    #[test]
    fn parses_dongping_fragment() {
        let game = parse_import_text(&format!("{INIT}#h2e2-h9g7")).unwrap();
        assert_eq!(game.fen, INIT);
        assert_eq!(game.moves, vec!["h2e2".to_string(), "h9g7".to_string()]);
    }

    #[test]
    fn parses_pgn_text() {
        let text = "[Format \"Chinese\"]\n\n1. 炮二平五 *\n";
        let game = parse_import_text(text).unwrap();
        assert_eq!(game.moves, vec!["h2e2".to_string()]);
    }

    #[test]
    fn rejects_garbled_text() {
        assert!(parse_import_text("这不是棋谱 abcxyz").is_err());
    }
}

