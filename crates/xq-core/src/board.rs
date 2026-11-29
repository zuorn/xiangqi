//! 棋盘表示与 FEN 互转，语义与 Java 版 `XiangqiUtils` / `ChessBoard` 一致。

use serde::{Deserialize, Serialize};

/// 标准开局 FEN。
pub const INIT_FEN: &str =
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

/// 棋盘：10 行 x 9 列，行 0 在上（黑方底线）。
pub type Grid = [[char; 9]; 10];

pub const EMPTY: char = ' ';

/// 棋盘坐标：`x` 为列 0..8，`y` 为行 0..9。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// 一步着法，坐标语义同 [`Point`]。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct Step {
    pub start: Point,
    pub end: Point,
}

impl Step {
    pub const fn new(start: Point, end: Point) -> Self {
        Self { start, end }
    }
}

/// 红方棋子为大写字母。
pub fn is_red(c: char) -> bool {
    c.is_ascii_uppercase()
}

/// 坐标是否在棋盘内。
pub fn in_bounds(p: Point) -> bool {
    (0..9).contains(&p.x) && (0..10).contains(&p.y)
}

/// 标准开局棋盘，对应 `ChessBoard.initChessBoard`。
pub fn init_board() -> Grid {
    let mut g = [[EMPTY; 9]; 10];
    g[0] = ['r', 'n', 'b', 'a', 'k', 'a', 'b', 'n', 'r'];
    g[9] = ['R', 'N', 'B', 'A', 'K', 'A', 'B', 'N', 'R'];
    g[2][1] = 'c';
    g[2][7] = 'c';
    for col in (0..9).step_by(2) {
        g[3][col] = 'p';
        g[6][col] = 'P';
    }
    g[7][1] = 'C';
    g[7][7] = 'C';
    g
}

/// 局面合法性，对应 `XiangqiUtils.validateChessBoard`。
/// 注意保留 Java 版判定：将/帅只限制在两侧九宫，不区分红黑。
pub fn validate_board(grid: &Grid) -> bool {
    use std::collections::HashMap;
    let mut counts: HashMap<char, u32> = HashMap::new();
    for (i, row) in grid.iter().enumerate() {
        for (j, &c) in row.iter().enumerate() {
            if (c == 'k' || c == 'K') && ((i > 2 && i < 7) || j < 3 || j > 5) {
                return false;
            }
            if (c == 'b' || c == 'B')
                && ((i != 0 && i != 2 && i != 4 && i != 5 && i != 7 && i != 9)
                    || (j != 0 && j != 2 && j != 4 && j != 6 && j != 8))
            {
                return false;
            }
            if (c == 'a' || c == 'A')
                && ((i > 2 && i < 7)
                    || j < 3
                    || j > 5
                    || (i <= 2 && (i + j) % 2 == 0)
                    || (i >= 7 && (i + j) % 2 == 1))
            {
                return false;
            }
            if c != EMPTY {
                *counts.entry(c).or_insert(0) += 1;
            }
        }
    }
    for (key, value) in &counts {
        if matches!(*key, 'r' | 'R' | 'b' | 'B' | 'a' | 'A' | 'c' | 'C' | 'n' | 'N') && *value > 2 {
            return false;
        }
        if matches!(*key, 'p' | 'P') && *value > 5 {
            return false;
        }
    }
    counts.get(&'k') == Some(&1) && counts.get(&'K') == Some(&1)
}

/// FEN 是否以黑方视角书写（红方在上），对应 `XiangqiUtils.isReverse`。
pub fn is_reverse(fen: &str) -> bool {
    let r_index = fen.find('K').map(|i| i as i32).unwrap_or(-1);
    let b_index = fen.find('k').map(|i| i as i32).unwrap_or(-1);
    if r_index == -1 && b_index == -1 {
        return false;
    }
    if r_index == -1 || b_index == -1 {
        // 只有一个将时，用第 5 个 '/'（河界后）判断先后。
        let bytes = fen.as_bytes();
        let mut x_index: i32 = 0;
        for _ in 0..5 {
            let from = (x_index + 1).max(0) as usize;
            x_index = bytes
                .iter()
                .enumerate()
                .skip(from)
                .find(|&(_, &c)| c == b'/')
                .map(|(i, _)| i as i32)
                .unwrap_or(-1);
        }
        return if r_index == -1 { b_index > x_index } else { r_index < x_index };
    }
    r_index < b_index
}

/// FEN 转棋盘。格式非法时返回 `None`（Java 版会静默保留半截棋盘）。
pub fn fen_to_board(fen: &str) -> Option<Grid> {
    let placement = fen.split(' ').next().unwrap_or("");
    let rows: Vec<&str> = placement.split('/').collect();
    if rows.len() != 10 {
        return None;
    }
    let reversed = is_reverse(fen);
    let mut grid = [[EMPTY; 9]; 10];
    for (i, row) in rows.iter().enumerate() {
        let target_row = if reversed { 9 - i } else { i };
        let chars: Vec<char> = row.chars().collect();
        let mut p = 0usize;
        for k in 0..chars.len() {
            let c = if reversed { chars[chars.len() - 1 - k] } else { chars[k] };
            if ('1'..='9').contains(&c) {
                p += (c as u8 - b'0') as usize;
            } else {
                if p >= 9 {
                    return None;
                }
                grid[target_row][p] = c;
                p += 1;
            }
            if p > 9 {
                return None;
            }
        }
        if p != 9 {
            return None;
        }
    }
    Some(grid)
}

/// 棋盘转 FEN，对应 `ChessBoard.fenCode`。`red_go` 为 `None` 时不带行棋方后缀。
pub fn board_to_fen(grid: &Grid, red_go: Option<bool>) -> String {
    let mut s = String::with_capacity(90);
    for (i, row) in grid.iter().enumerate() {
        let mut count = 0;
        for &c in row {
            if c != EMPTY {
                if count != 0 {
                    s.push_str(&count.to_string());
                    count = 0;
                }
                s.push(c);
            } else {
                count += 1;
            }
        }
        if count != 0 {
            s.push_str(&count.to_string());
        }
        if i != 9 {
            s.push('/');
        }
    }
    match red_go {
        Some(true) => s.push_str(" w - - 0 1"),
        Some(false) => s.push_str(" b - - 0 1"),
        None => {}
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn init_board_matches_init_fen() {
        let grid = fen_to_board(INIT_FEN).expect("init fen parses");
        assert_eq!(grid, init_board());
        assert_eq!(board_to_fen(&grid, Some(true)), INIT_FEN);
        assert_eq!(board_to_fen(&grid, None), INIT_FEN.split(' ').next().unwrap());
    }

    #[test]
    fn reversed_fen_normalizes_to_same_board() {
        let fen = "RNBAKABNR/9/1C5C1/P1P1P1P1P/9/9/p1p1p1p1p/1c5c1/9/rnbakabnr w - - 0 1";
        assert!(is_reverse(fen));
        assert_eq!(fen_to_board(fen).unwrap(), init_board());
    }

    #[test]
    fn is_reverse_detects_standard_fen() {
        assert!(!is_reverse(INIT_FEN));
        assert!(!is_reverse("4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1"));
    }

    #[test]
    fn invalid_fen_returns_none() {
        assert!(fen_to_board("rnbakabnr/9/1c5c1/p1p1p1p1p w - - 0 1").is_none());
        assert!(fen_to_board("rnbakabnr9/9/9/9/9/9/9/9/9/9 w - - 0 1").is_none());
        assert!(fen_to_board("8/9/9/9/9/9/9/9/9/9 w - - 0 1").is_none());
    }

    #[test]
    fn validate_board_checks_placement_and_counts() {
        assert!(validate_board(&init_board()));
        assert!(validate_board(&fen_to_board("4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1").unwrap()));

        let mut no_red_king = init_board();
        no_red_king[9][4] = EMPTY;
        assert!(!validate_board(&no_red_king));

        let mut six_pawns = init_board();
        six_pawns[3][1] = 'p';
        assert!(!validate_board(&six_pawns));

        let mut rook_in_river = init_board();
        rook_in_river[9][0] = EMPTY;
        rook_in_river[4][4] = 'R';
        assert!(validate_board(&rook_in_river));
    }
}
