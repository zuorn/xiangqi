//! 棋谱树模型与 PGN 读写，语义与 Java 版 `com.sojourners.chess.manual` 一致。
//!
//! 模型对应 Java `ChessManual` / `ManualRecord`；PGN 解析、写出与编码探测在
//! [`pgn`] 子模块，翻译规则复用 `xq-core` 的记谱函数。

pub mod cbr;
pub mod import_;
pub mod pgn;
pub mod txq;
pub mod xqf;

use xq_core::{
    cn_to_step, fen_to_board, in_bounds, step_for_board, step_for_engine, translate, try_move, Grid,
    MoveError, Step, EMPTY,
};

pub use cbr::{encode_cbr, read_cbr, save_cbr};
pub use import_::{read_import_file, parse_import_text, ImportedGame};
pub use pgn::{parse_pgn_text, pgn_text, read_pgn, save_pgn};
pub use txq::{parse_txq_text, read_txq, save_txq, txq_text};
pub use xqf::{encode_xqf, read_xqf, save_xqf};

/// 棋谱节点，对应 Java `ManualRecord`。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ManualRecord {
    pub id: i32,
    pub score: Option<i32>,
    pub mv: Option<String>,
    pub cn: Option<String>,
    pub remark: Option<String>,
    pub next: usize,
    pub children: Vec<ManualRecord>,
}

impl ManualRecord {
    /// 普通着法节点；`mv` 为引擎坐标，`cn` 为中文记谱。
    pub fn new(id: i32, mv: Option<&str>, cn: Option<&str>) -> Self {
        Self {
            id,
            mv: mv.map(str::to_string),
            cn: cn.map(str::to_string),
            ..Default::default()
        }
    }

    /// 根节点：`id=0, cnMove="开始局面", score=0`。
    pub fn head() -> Self {
        Self {
            id: 0,
            score: Some(0),
            cn: Some("开始局面".to_string()),
            ..Default::default()
        }
    }
}

/// 棋谱，对应 Java `ChessManual`；元数据可为空。
#[derive(Clone, Debug, PartialEq)]
pub struct ChessManual {
    pub name: Option<String>,
    pub date: Option<String>,
    pub city: Option<String>,
    pub red: Option<String>,
    pub black: Option<String>,
    pub fen: String,
    pub head: ManualRecord,
}

impl ChessManual {
    pub fn new(fen: &str) -> Self {
        Self {
            name: None,
            date: None,
            city: None,
            red: None,
            black: None,
            fen: fen.to_string(),
            head: ManualRecord::head(),
        }
    }
}

fn apply_step(grid: &mut Grid, step: Step) {
    if !in_bounds(step.start) || !in_bounds(step.end) {
        return;
    }
    grid[step.end.y as usize][step.end.x as usize] = grid[step.start.y as usize][step.start.x as usize];
    grid[step.start.y as usize][step.start.x as usize] = EMPTY;
}

/// 中文记谱线性反解，对应 `PgnChessManualImpl.translateCnMove`：只走主链。
pub(crate) fn translate_cn_main_line(cm: &mut ChessManual) {
    let Some(mut grid) = fen_to_board(&cm.fen) else {
        return;
    };
    let mut cur = &mut cm.head;
    loop {
        if cur.id > 0 {
            if let Some(cn) = cur.cn.clone() {
                if !cn.is_empty() {
                    if let Some(step) = cn_to_step(&grid, &cn) {
                        cur.mv = Some(step_for_engine(step));
                        apply_step(&mut grid, step);
                    }
                }
            }
        }
        let next = cur.next;
        let Some(child) = cur.children.get_mut(next) else {
            break;
        };
        cur = child;
    }
}

/// ICCS 着法翻译，对应 `ChessManualService.translate`：DFS 全树，进入前落子、返回后撤销。
pub(crate) fn translate_iccs(cm: &mut ChessManual) {
    let Some(mut grid) = fen_to_board(&cm.fen) else {
        return;
    };
    walk_iccs(&mut cm.head, &mut grid);
}

fn walk_iccs(rec: &mut ManualRecord, grid: &mut Grid) {
    let mut undo: Option<(Step, char)> = None;
    if rec.id > 0 {
        if let Some(mv) = rec.mv.clone() {
            if !mv.is_empty() {
                rec.cn = Some(translate(grid, &mv, false));
                if let Some(step) = step_for_board(&mv) {
                    if in_bounds(step.start) && in_bounds(step.end) {
                        let captured = grid[step.end.y as usize][step.end.x as usize];
                        apply_step(grid, step);
                        undo = Some((step, captured));
                    }
                }
            }
        }
    }
    for child in &mut rec.children {
        walk_iccs(child, grid);
    }
    if let Some((step, captured)) = undo {
        grid[step.start.y as usize][step.start.x as usize] = grid[step.end.y as usize][step.end.x as usize];
        grid[step.end.y as usize][step.end.x as usize] = captured;
    }
}

/// 由起始 FEN 与引擎坐标着法序列构建线性主链棋谱，用于保存对局记录。
/// 中文记谱由 `xq-core::translate` 按每步走子前的局面生成。
pub fn build_linear(fen: &str, moves: &[String]) -> Result<ChessManual, String> {
    let mut grid = fen_to_board(fen).ok_or("bad_fen")?;
    let mut flat = Vec::with_capacity(moves.len());
    for (i, mv) in moves.iter().enumerate() {
        let step = step_for_board(mv).ok_or("bad_move")?;
        let cn = translate(&grid, mv, false);
        let (next, _) = try_move(&grid, step.start, step.end).map_err(|e| match e {
            MoveError::Illegal => "illegal",
            MoveError::SelfCheck => "self_check",
        })?;
        grid = next;
        flat.push(ManualRecord::new(i as i32 + 1, Some(mv), Some(&cn)));
    }
    let mut cm = ChessManual::new(fen);
    let mut nested: Option<ManualRecord> = None;
    for mut rec in flat.into_iter().rev() {
        if let Some(child) = nested.take() {
            rec.children.push(child);
        }
        rec.next = 0;
        nested = Some(rec);
    }
    if let Some(first) = nested {
        cm.head.children.push(first);
    }
    Ok(cm)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FEN: &str =
        "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

    fn sample() -> ChessManual {
        let mut cm = ChessManual::new(FEN);
        cm.name = Some("测试".into());
        cm.city = Some("北京".into());
        cm.date = Some("2026-11-29".into());
        cm.red = Some("甲".into());
        cm.black = Some("乙".into());
        cm.head.remark = Some("开局备注".into());
        let mut m1 = ManualRecord::new(1, Some("h2e2"), Some("炮二平五"));
        m1.remark = Some("中炮".into());
        m1.children.push(ManualRecord::new(2, Some("h9g7"), Some("马８进７")));
        cm.head.children.push(m1);
        cm
    }

    #[test]
    fn pgn_text_matches_java_layout() {
        let expected = concat!(
            "[Game \"Chinese Chess\"]\r\n",
            "[Event \"测试\"]\r\n",
            "[Site \"北京\"]\r\n",
            "[Date \"2026-11-29\"]\r\n",
            "[Red \"甲\"]\r\n",
            "[Black \"乙\"]\r\n",
            "[Result \"*\"]\r\n",
            "[FEN \"rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1\"]\r\n",
            "[Format \"Chinese\"]\r\n",
            "{开局备注}\r\n",
            "\r\n",
            "1. 炮二平五 {中炮}\r\n",
            "    马８进７ \r\n",
            "*",
        );
        assert_eq!(pgn_text(&sample()), expected);
    }

    #[test]
    fn parse_roundtrips_written_text() {
        let cm = parse_pgn_text(&pgn_text(&sample()));
        assert_eq!(cm, sample());
    }

    #[test]
    fn null_metadata_is_written_like_java() {
        let cm = ChessManual::new(FEN);
        let text = pgn_text(&cm);
        assert!(text.contains("[Event \"null\"]\r\n"));
        assert!(text.contains("[Site \"null\"]\r\n"));
        assert!(text.ends_with("\r\n\r\n*"));
    }

    #[test]
    fn build_linear_nests_main_line_with_cn() {
        let moves = vec!["h2e2".to_string(), "h9g7".to_string()];
        let cm = build_linear(FEN, &moves).unwrap();
        assert_eq!(cm.fen, FEN);
        let first = &cm.head.children[0];
        assert_eq!(first.id, 1);
        assert_eq!(first.mv.as_deref(), Some("h2e2"));
        assert_eq!(first.cn.as_deref(), Some("炮二平五"));
        assert_eq!(first.next, 0);
        let second = &first.children[0];
        assert_eq!(second.id, 2);
        assert_eq!(second.mv.as_deref(), Some("h9g7"));
        assert_eq!(second.cn.as_deref(), Some("马８进７"));
    }

    #[test]
    fn build_linear_handles_black_to_move_fen() {
        let fen = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1";
        let cm = build_linear(fen, &["h9g7".to_string()]).unwrap();
        assert_eq!(cm.head.children[0].cn.as_deref(), Some("马８进７"));
    }

    #[test]
    fn build_linear_rejects_illegal_move() {
        assert_eq!(
            build_linear(FEN, &["b0b1".to_string()]).unwrap_err(),
            "illegal"
        );
    }

    #[test]
    fn xqf_encode_writes_header_and_main_line() {
        let cm = sample();
        let bytes = encode_xqf(&cm).unwrap();
        assert!(bytes.starts_with(b"XQ"));
        assert_eq!(bytes[2], 18);
        // 头 1024 字节 + 根节点 4 字节 + 第一步 4 字节 + 第二步 4 字节。
        assert!(bytes.len() >= 1024 + 12);
        // 标题「测试」GBK 写入偏移 80：首字节为长度，随后为 GBK 编码。
        let (gbk, _, _) = encoding_rs::GBK.encode("测试");
        assert_eq!(bytes[80], gbk.len() as u8);
        assert_eq!(&bytes[81..81 + gbk.len()], &gbk[..]);
    }

    #[test]
    fn cbr_encode_writes_header_and_main_line() {
        let cm = sample();
        let bytes = encode_cbr(&cm).unwrap();
        assert_eq!(&bytes[..15], b"CCBridge Record");
        assert_eq!(bytes[19], 2);
        // 头 2112 字节 + 根节点 4 字节 + 两步各 4 字节。
        assert!(bytes.len() >= 2112 + 12);
        // 走棋方：默认红方编码 1。
        assert_eq!(bytes[2112], 1);
    }

    #[test]
    fn xqf_cbr_reject_bad_position() {
        // 单字占位不足以凑满 9 列，布局校验应失败。
        let mut cm = ChessManual::new("9/9/9/9/9/9/9/9/9/1 w - - 0 1");
        let _ = &mut cm;
        assert!(encode_xqf(&cm).is_err());
        assert!(encode_cbr(&cm).is_err());
    }

    #[test]
    fn build_linear_roundtrips_through_pgn_text() {
        let moves = vec!["h2e2".to_string(), "h9g7".to_string()];
        let cm = build_linear(FEN, &moves).unwrap();
        let back = parse_pgn_text(&pgn_text(&cm));
        assert_eq!(back.fen, FEN);
        let first = &back.head.children[0];
        assert_eq!(first.mv.as_deref(), Some("h2e2"));
        assert_eq!(first.children[0].mv.as_deref(), Some("h9g7"));
    }
}
