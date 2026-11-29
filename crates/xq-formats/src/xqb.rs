//! XQB 库：Java `XqbOpenBook` 的键编码、镜像与查询移植。

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags};
use xq_core::Grid;

use crate::{step_for_engine, win_rate, BookEntry};

pub struct XqbBook {
    conn: Connection,
    name: String,
}

pub struct XqbKey {
    pub key: Vec<u8>,
    pub mirror_ud: bool,
    pub mirror_lr: bool,
    pub rows: usize,
    pub cols: usize,
}

impl XqbBook {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok(Self { conn, name })
    }

    pub fn source(&self) -> &str {
        &self.name
    }

    /// 对应 `XqbOpenBook.get(char[][], boolean)` + `BookQuery`。
    pub fn get(&mut self, grid: &Grid, red_go: bool) -> Vec<BookEntry> {
        let key = xqb_key(grid, red_go);
        let mut stmt = match self
            .conn
            .prepare("select Move,Score,Win,Draw,Lost,Valid,Memo from book where key=?1")
        {
            Ok(stmt) => stmt,
            Err(e) => {
                eprintln!("XQB {}: {e}", self.name);
                return Vec::new();
            }
        };
        let rows = match stmt.query_map(params![key.key], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<String>>(6)?,
            ))
        }) {
            Ok(rows) => rows,
            Err(e) => {
                eprintln!("XQB {}: {e}", self.name);
                return Vec::new();
            }
        };

        let mut results = Vec::new();
        for row in rows {
            let Ok((vmove, score, win, draw, lost, note)) = row else {
                continue;
            };
            let (score, win, draw, lost) =
                (score as i32, win as i32, draw as i32, lost as i32);
            let vmove = mirror_move(
                vmove as i32,
                key.mirror_ud,
                key.mirror_lr,
                key.rows,
                key.cols,
            );
            let from = vmove >> 8;
            let to = vmove & 0xFF;
            results.push(BookEntry {
                mv: step_for_engine(from & 0xF, from >> 4, to & 0xF, to >> 4),
                score,
                win_rate: win_rate(win, draw, lost),
                win,
                draw,
                lost,
                note,
                source: self.name.clone(),
            });
        }
        results
    }
}

/// 对应 `XqbOpenBook.MirrorMove`。
fn mirror_move(move_: i32, mirror_ud: bool, mirror_lr: bool, rows: usize, cols: usize) -> i32 {
    if !(mirror_ud || mirror_lr) {
        return move_;
    }
    let mut from_row = move_ >> 12;
    let mut from_col = (move_ >> 8) & 0xF;
    let mut to_row = (move_ >> 4) & 0xF;
    let mut to_col = move_ & 0xF;
    if mirror_ud {
        from_row = rows as i32 - 1 - from_row;
        to_row = rows as i32 - 1 - to_row;
        from_col = cols as i32 - 1 - from_col;
        to_col = cols as i32 - 1 - to_col;
    }
    if mirror_lr {
        from_col = cols as i32 - 1 - from_col;
        to_col = cols as i32 - 1 - to_col;
    }
    (from_row << 12) | (from_col << 8) | (to_row << 4) | to_col
}

fn xqb_piece_code(c: char) -> i8 {
    match c {
        'X' | 'x' => 0,
        'R' => 1,
        'N' => 2,
        'B' => 3,
        'A' => 4,
        'K' => 5,
        'C' => 6,
        'P' => 7,
        'r' => 9,
        'n' => 10,
        'b' => 11,
        'a' => 12,
        'k' => 13,
        'c' => 14,
        'p' => 15,
        _ => -1,
    }
}

/// 对应 `XqbOpenBook.FenToKey`（从棋盘与走子方直接生成，等价于先拼 FEN）。
pub fn xqb_key(grid: &Grid, red_go: bool) -> XqbKey {
    let rows = 10usize;
    let cols = 9usize;
    let size = rows * cols;
    // Java: turn 0 = black to move；黑走时先做颜色翻转，再上下镜像。
    let black_to_move = !red_go;

    let mut ary = vec![-1i8; size];
    for (y, row) in grid.iter().enumerate() {
        for (x, &ch) in row.iter().enumerate() {
            if ch == ' ' {
                continue;
            }
            let mapped = if black_to_move {
                (ch as u8 ^ 0x20) as char
            } else {
                ch
            };
            ary[y * cols + x] = xqb_piece_code(mapped);
        }
    }

    let mut mirror_ud = false;
    if black_to_move {
        for row in 0..rows / 2 {
            for col in 0..cols {
                ary.swap(
                    row * cols + col,
                    (rows - 1 - row) * cols + (cols - 1 - col),
                );
            }
        }
        mirror_ud = true;
    }

    let mut mirror_lr = false;
    'outer: for row in 0..rows {
        for col in 0..cols / 2 {
            let left = ary[row * cols + col];
            let right = ary[row * cols + (cols - 1 - col)];
            if left != right {
                mirror_lr = right > left;
                break 'outer;
            }
        }
    }
    if mirror_lr {
        for row in 0..rows {
            for col in 0..cols / 2 {
                ary.swap(row * cols + col, row * cols + (cols - 1 - col));
            }
        }
    }

    let mut key = Vec::with_capacity(64);
    let mut buffer: i32 = 0;
    let mut bits: i32 = 0;
    const BUFFER_BITS: i32 = 32;
    const CODE_BITS: i32 = 4;
    for index in 0..size {
        if ary[index] == -1 {
            bits += 1;
        } else {
            buffer |= 1i32.wrapping_shl((BUFFER_BITS - bits - 1) as u32);
            buffer |= (ary[index] as i32 & 0xFF)
                .wrapping_shl((BUFFER_BITS - bits - 1 - CODE_BITS) as u32);
            bits += 1 + CODE_BITS;
        }
        let next_bits = if index == size - 1 {
            0
        } else if ary[index + 1] == -1 {
            1
        } else {
            CODE_BITS + 1
        };
        if index == size - 1 || BUFFER_BITS - bits < next_bits {
            let threshold = if index == size - 1 { 1 } else { 8 };
            while bits >= threshold {
                key.push(((buffer >> (BUFFER_BITS - 8)) & 0xFF) as u8);
                buffer = buffer.wrapping_shl(8);
                bits -= 8;
            }
        }
    }

    XqbKey {
        key,
        mirror_ud,
        mirror_lr,
        rows,
        cols,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_core::INIT_FEN;

    #[test]
    fn symmetric_start_normalizes_black_turn_to_same_key() {
        let grid = xq_core::fen_to_board(INIT_FEN).unwrap();
        let key = xqb_key(&grid, true);
        assert!(!key.mirror_ud);
        assert!(!key.mirror_lr);
        assert!(!key.key.is_empty());
        // 初始局面 180° 对称且换色后不变，黑走时键与红走相同但带 UD 镜像标记。
        let black = xqb_key(&grid, false);
        assert!(black.mirror_ud);
        assert_eq!(black.key, key.key);
    }

    #[test]
    fn asymmetric_position_changes_key_for_black_turn() {
        let grid =
            xq_core::fen_to_board("rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 0 1")
                .unwrap();
        let red = xqb_key(&grid, true);
        let black = xqb_key(&grid, false);
        assert!(black.mirror_ud);
        assert_ne!(red.key, black.key);
    }
}
