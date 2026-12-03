//! 中文记谱，语义与 Java 版 `XiangqiUtils.translate` / `getSameFilePrefix` 一致。
//!
//! 红方用中文数字（九八七六五四三二一），黑方用全角数字（１-９）。

use crate::board::{in_bounds, is_red, Grid, Step, EMPTY};
use crate::moves::step_for_board;

fn piece_name(c: char) -> Option<&'static str> {
    match c {
        'r' | 'R' => Some("车"),
        'n' | 'N' => Some("马"),
        'b' => Some("象"),
        'B' => Some("相"),
        'a' => Some("士"),
        'A' => Some("仕"),
        'k' => Some("将"),
        'K' => Some("帅"),
        'c' | 'C' => Some("炮"),
        'p' => Some("卒"),
        'P' => Some("兵"),
        _ => None,
    }
}

/// 全角数字 ０-９。
fn fullwidth(n: i32) -> char {
    char::from_u32(0xFF10 + n as u32).unwrap_or('０')
}

fn numeral(n: i32) -> Option<&'static str> {
    match n {
        1 => Some("一"),
        2 => Some("二"),
        3 => Some("三"),
        4 => Some("四"),
        5 => Some("五"),
        6 => Some("六"),
        7 => Some("七"),
        8 => Some("八"),
        9 => Some("九"),
        _ => None,
    }
}

/// 红方把全角数字转成中文数字；黑方原样保留全角数字。
fn push_position(out: &mut String, pos: char, red_side: bool) {
    if red_side {
        if let Some(c) = numeral(pos as i32 - '０' as i32) {
            out.push_str(c);
        }
    } else {
        out.push(pos);
    }
}

/// 从列号得到记谱位置数字，对应 `getPos`。
fn get_pos(j: usize, red_side: bool) -> char {
    if red_side {
        fullwidth(9 - j as i32)
    } else {
        fullwidth(j as i32 + 1)
    }
}

fn direction_word(red_side: bool, from_i: usize, to_i: usize) -> &'static str {
    let forward = if red_side { from_i > to_i } else { from_i < to_i };
    if forward {
        "进"
    } else {
        "退"
    }
}

/// 同名棋子同线时的前/中/后消歧，对应 `getSameFilePrefix`。
fn same_file_prefix(
    grid: &Grid,
    from_i: usize,
    from_j: usize,
    to_i: usize,
    to_j: usize,
    piece: char,
    red_side: bool,
    has_go: bool,
) -> Option<String> {
    let counts_here = |i: usize, j: usize| !(has_go && i == to_i && j == to_j) && grid[i][j] == piece;
    if matches!(piece, 'r' | 'c' | 'n' | 'R' | 'C' | 'N') {
        if (0..from_i).any(|i| counts_here(i, from_j)) {
            return Some(if red_side { "后" } else { "前" }.to_string());
        }
        if ((from_i + 1)..10).any(|i| counts_here(i, from_j)) {
            return Some(if red_side { "前" } else { "后" }.to_string());
        }
        return None;
    }
    if !matches!(piece, 'p' | 'P') {
        return None;
    }
    let before = (0..from_i).filter(|&i| counts_here(i, from_j)).count() as i32;
    let after = ((from_i + 1)..10).filter(|&i| counts_here(i, from_j)).count() as i32;
    if before == 0 && after == 0 {
        return None;
    }
    if before + after >= 3 {
        return numeral(if red_side { before } else { after } + 1).map(str::to_string);
    }
    let mut left = 0i32;
    let mut right = 0i32;
    for j in ((from_j + 1)..9).rev() {
        let count = (0..10).filter(|&i| counts_here(i, j)).count() as i32;
        if count > 1 {
            right += count;
            break;
        }
    }
    for j in (0..from_j).rev() {
        let count = (0..10).filter(|&i| counts_here(i, j)).count() as i32;
        if count > 1 {
            left += count;
            break;
        }
    }
    if left == 0 && right == 0 {
        if before == 1 && after == 1 {
            Some("中".to_string())
        } else if after == 0 {
            Some(if red_side { "后" } else { "前" }.to_string())
        } else if before == 0 {
            Some(if red_side { "前" } else { "后" }.to_string())
        } else {
            None
        }
    } else if left > 0 {
        numeral(if red_side { before } else { after + left } + 1).map(str::to_string)
    } else {
        numeral(if red_side { before + right } else { after } + 1).map(str::to_string)
    }
}

/// 引擎着法转中文记谱，对应 `XiangqiUtils.translate`。
///
/// `has_go` 为 true 时取目标格棋子（用于"去到某格"的场景）。
pub fn translate(grid: &Grid, mv: &str, has_go: bool) -> String {
    let b = mv.as_bytes();
    if b.len() < 4 {
        return mv.to_string();
    }
    let (a, b1, c, d) = (b[0], b[1], b[2], b[3]);
    let valid = |col: u8, row: u8| (b'a'..=b'i').contains(&col) && (b'0'..=b'9').contains(&row);
    if !valid(a, b1) || !valid(c, d) {
        return mv.to_string();
    }
    let from_i = 9 - (b1 - b'0') as i32;
    let to_i = 9 - (d - b'0') as i32;
    let from_j = (a - b'a') as i32;
    let to_j = (c - b'a') as i32;
    let (fi, ti) = (from_i as usize, to_i as usize);
    let (fj, tj) = (from_j as usize, to_j as usize);

    let piece = if has_go { grid[ti][tj] } else { grid[fi][fj] };
    let Some(name) = piece_name(piece) else {
        return mv.to_string();
    };
    let red_side = is_red(piece);

    let mut out = String::new();
    match same_file_prefix(grid, fi, fj, ti, tj, piece, red_side, has_go) {
        Some(prefix) => {
            out.push_str(&prefix);
            out.push_str(name);
        }
        None => {
            out.push_str(name);
            let pos = get_pos(fj, red_side);
            push_position(&mut out, pos, red_side);
        }
    }

    if fi == ti && fj != tj {
        out.push('平');
        let pos = get_pos(tj, red_side);
        push_position(&mut out, pos, red_side);
    } else if fi != ti && fj == tj {
        out.push_str(direction_word(red_side, fi, ti));
        let pos = fullwidth((fi as i32 - ti as i32).abs());
        push_position(&mut out, pos, red_side);
    } else {
        out.push_str(direction_word(red_side, fi, ti));
        let pos = get_pos(tj, red_side);
        push_position(&mut out, pos, red_side);
    }
    out
}

/// 连续翻译引擎着法序列，着法间用两个空格分隔，对应 `ChessBoard.translate(List)`。
pub fn translate_pv(grid: &Grid, moves: &[String]) -> String {
    let mut copy = *grid;
    let mut parts: Vec<String> = Vec::new();
    for mv in moves {
        let text = translate(&copy, mv, false);
        // 源格没有棋子或格式不是 ICCS 时 translate 会原样返回着法，
        // 后续着法也就无法保证和棋盘同步了，这里直接截断，
        // 避免把 "e2g2" 这类引擎坐标混进中文棋谱。
        if text == *mv {
            break;
        }
        parts.push(text);
        if let Some(step) = step_for_board(mv) {
            raw_move(&mut copy, step);
        }
    }
    parts.join("  ")
}

fn cn_piece(c: char) -> Option<char> {
    Some(match c {
        '车' => 'r',
        '马' => 'n',
        '相' => 'B',
        '象' => 'b',
        '士' => 'a',
        '仕' => 'A',
        '将' => 'k',
        '帅' => 'K',
        '炮' => 'C',
        '卒' => 'p',
        '兵' => 'P',
        _ => return None,
    })
}

fn cn_digit(c: char) -> Option<i32> {
    Some(match c {
        '一' => 1,
        '二' => 2,
        '三' => 3,
        '四' => 4,
        '五' => 5,
        '六' => 6,
        '七' => 7,
        '八' => 8,
        '九' => 9,
        _ => return None,
    })
}

fn full_digit(c: char) -> Option<i32> {
    let n = c as i32 - '１' as i32;
    (0..=8).contains(&n).then_some(n)
}

/// 中文记谱转着法，对应 `XiangqiUtils.translateCnMove`；ASCII 数字按全角处理。
///
/// Java 遇到非法记谱会抛异常；这里统一返回 `None`。合法记谱的解析结果逐格一致。
pub fn cn_to_step(grid: &Grid, text: &str) -> Option<Step> {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() < 4 {
        return None;
    }
    let to_fullwidth = |c: char| match c {
        '1'..='9' => char::from_u32('１' as u32 + (c as u32 - '1' as u32)).unwrap_or(c),
        _ => c,
    };
    let a = chars[0];
    let b = to_fullwidth(chars[1]);
    let c = chars[2];
    let d = to_fullwidth(chars[3]);
    let is_red = cn_digit(d).is_some();
    let color = |piece: char| {
        if is_red {
            piece.to_ascii_uppercase()
        } else {
            piece.to_ascii_lowercase()
        }
    };

    let mut from_i = 0i32;
    let mut from_j = 0i32;
    let piece;

    if a == '前' || a == '中' || a == '后' {
        piece = color(cn_piece(b)?);
        let is_pawn = piece == 'p' || piece == 'P';
        for j in 0..9 {
            let rows: Vec<i32> = (0..10).filter(|&i| grid[i as usize][j] == piece).map(|i| i as i32).collect();
            let hit = if is_pawn {
                rows.len() == 2 || rows.len() == 3
            } else {
                rows.len() == 2
            };
            if hit {
                from_j = j as i32;
                from_i = if a == '前' {
                    if is_red { rows[0] } else { rows[rows.len() - 1] }
                } else if a == '中' {
                    rows[1]
                } else if is_red {
                    rows[rows.len() - 1]
                } else {
                    rows[0]
                };
                break;
            }
        }
    } else if matches!(a, '一' | '二' | '三' | '四' | '五') {
        piece = color(cn_piece(b)?);
        let mut columns: Vec<Vec<i32>> = Vec::with_capacity(9);
        for j in 0..9 {
            let mut rows: Vec<i32> = (0..10)
                .filter(|&i| grid[i as usize][j] == piece)
                .map(|i| i as i32)
                .collect();
            if rows.len() == 1 {
                rows.clear();
            }
            columns.push(rows);
        }
        let mut n = cn_digit(a)?;
        if is_red {
            for j in (0..9).rev() {
                let len = columns[j].len() as i32;
                if n > len {
                    n -= len;
                } else {
                    from_j = j as i32;
                    from_i = columns[j][(n - 1) as usize];
                    break;
                }
            }
        } else {
            for (j, rows) in columns.iter().enumerate() {
                let len = rows.len() as i32;
                if n > len {
                    n -= len;
                } else {
                    from_j = j as i32;
                    from_i = rows[(len - n) as usize];
                    break;
                }
            }
        }
    } else {
        piece = color(cn_piece(a)?);
        from_j = if is_red {
            8 - (cn_digit(b)? - 1)
        } else {
            full_digit(b)?
        };
        for (i, row) in grid.iter().enumerate() {
            if row[from_j as usize] == piece {
                from_i = i as i32;
                break;
            }
        }
    }

    let dist = if is_red { cn_digit(d)? } else { full_digit(d)? + 1 };
    let mut to_i = 0i32;
    let mut to_j = 0i32;
    if c == '进' || c == '退' {
        if matches!(piece, 'r' | 'c' | 'p' | 'k' | 'R' | 'C' | 'P' | 'K') {
            to_j = from_j;
            let g = if c == '进' { dist } else { -dist };
            to_i = if is_red { from_i - g } else { from_i + g };
        } else if matches!(piece, 'n' | 'N') {
            to_j = if is_red { 9 - dist } else { dist - 1 };
            let mut g = if (from_j - to_j).abs() == 1 { 2 } else { 1 };
            if c == '退' {
                g = -g;
            }
            to_i = if is_red { from_i - g } else { from_i + g };
        } else if matches!(piece, 'b' | 'B') {
            to_j = if is_red { 9 - dist } else { dist - 1 };
            let g = if c == '进' { 2 } else { -2 };
            to_i = if is_red { from_i - g } else { from_i + g };
        } else if matches!(piece, 'a' | 'A') {
            to_j = if is_red { 9 - dist } else { dist - 1 };
            let g = if c == '进' { 1 } else { -1 };
            to_i = if is_red { from_i - g } else { from_i + g };
        }
    } else if c == '平' {
        to_i = from_i;
        to_j = if is_red { 9 - dist } else { dist - 1 };
    }
    if !(0..10).contains(&from_i)
        || !(0..9).contains(&from_j)
        || !(0..10).contains(&to_i)
        || !(0..9).contains(&to_j)
    {
        return None;
    }
    Some(Step {
        start: crate::board::Point { x: from_j, y: from_i },
        end: crate::board::Point { x: to_j, y: to_i },
    })
}

fn raw_move(grid: &mut Grid, step: Step) {
    if !in_bounds(step.start) || !in_bounds(step.end) {
        return;
    }
    let (r1, c1) = (step.start.y as usize, step.start.x as usize);
    let (r2, c2) = (step.end.y as usize, step.end.x as usize);
    grid[r2][c2] = grid[r1][c1];
    grid[r1][c1] = EMPTY;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::{fen_to_board, init_board};

    fn board(fen: &str) -> Grid {
        fen_to_board(fen).expect("valid test fen")
    }

    #[test]
    fn opening_moves_are_named_correctly() {
        let g = init_board();
        assert_eq!(translate(&g, "h2e2", false), "炮二平五");
        assert_eq!(translate(&g, "b0c2", false), "马八进七");
        assert_eq!(translate(&g, "a3a4", false), "兵九进一");
        assert_eq!(translate(&g, "i9i8", false), "车９进１");
        assert_eq!(translate(&g, "b2b6", false), "炮八进四");
    }

    #[test]
    fn duplicated_pieces_use_positional_prefix() {
        let three_pawns = board("4k4/9/9/9/P8/P8/P8/9/9/4K4 w - - 0 1");
        assert_eq!(translate(&three_pawns, "a3a4", false), "后兵进一");
        assert_eq!(translate(&three_pawns, "a4b4", false), "中兵平八");

        let four_pawns = board("4k4/9/9/P8/P8/P8/P8/9/9/4K4 w - - 0 1");
        assert_eq!(translate(&four_pawns, "a3a4", false), "四兵进一");

        let rooks = board("r3k4/9/9/9/9/r8/9/9/9/4K4 w - - 0 1");
        assert_eq!(translate(&rooks, "a4a5", false), "前车退１");
        assert_eq!(translate(&rooks, "a9a8", false), "后车进１");
    }

    #[test]
    fn cn_moves_parse_back_to_engine_coordinates() {
        use crate::moves::step_for_engine;
        let g = init_board();
        let cases = [
            ("炮二平五", "h2e2"),
            ("马８进７", "h9g7"),
            ("马8进7", "h9g7"),
            ("兵七进一", "c3c4"),
            ("车一进一", "i0i1"),
            ("炮八进四", "b2b6"),
            ("车９进１", "i9i8"),
        ];
        for (text, mv) in cases {
            let step = cn_to_step(&g, text).unwrap_or_else(|| panic!("{text}"));
            assert_eq!(step_for_engine(step), mv, "{text}");
        }
        assert!(cn_to_step(&g, "炮二平").is_none());
        assert!(cn_to_step(&g, "").is_none());
    }

    #[test]
    fn cn_moves_disambiguate_same_file_pieces() {
        use crate::moves::step_for_engine;
        // 颜色由记谱数字判定（Java 语义）：黑方必须用全角数字。
        let rooks = board("r3k4/9/9/9/9/r8/9/9/9/4K4 w - - 0 1");
        assert_eq!(
            step_for_engine(cn_to_step(&rooks, "前车退１").unwrap()),
            "a4a5"
        );
        assert_eq!(
            step_for_engine(cn_to_step(&rooks, "后车进１").unwrap()),
            "a9a8"
        );

        let three_pawns = board("4k4/9/9/9/P8/P8/P8/9/9/4K4 w - - 0 1");
        assert_eq!(
            step_for_engine(cn_to_step(&three_pawns, "中兵平八").unwrap()),
            "a4b4"
        );
        assert_eq!(
            step_for_engine(cn_to_step(&three_pawns, "后兵进一").unwrap()),
            "a3a4"
        );

        let four_pawns = board("4k4/9/9/P8/P8/P8/P8/9/9/4K4 w - - 0 1");
        assert_eq!(
            step_for_engine(cn_to_step(&four_pawns, "四兵进一").unwrap()),
            "a3a4"
        );
    }

    #[test]
    fn pv_translation_applies_moves_sequentially() {
        let g = init_board();
        let pv = vec!["h2e2".to_string(), "h9g7".to_string()];
        assert_eq!(translate_pv(&g, &pv), "炮二平五  马８进７");
        assert_eq!(translate_pv(&g, &[]), "");
    }

    #[test]
    fn pv_translation_stops_when_a_move_cannot_be_named() {
        let g = init_board();
        // e2 上是红炮，但 g7 上没有红子，属于对不上的着法：
        // 这一手之后的着法就不可信，整段到此为止。
        let pv = vec![
            "h2e2".to_string(),
            "g7h9".to_string(),
            "b0c2".to_string(),
        ];
        assert_eq!(translate_pv(&g, &pv), "炮二平五");
    }
}
