//! Zobrist 键与 vmove 解码，逐位对齐 Java `ZobristUtils`。

use xq_core::Grid;

use crate::zobrist_table::ZOBRIST_TABLE;

const ZOBRIST_PLAYER: u64 = 0xA0CE_2AF9_0C45_2F58;

fn piece_index(c: char) -> Option<usize> {
    Some(match c {
        'K' => 0,
        'A' => 1,
        'B' => 2,
        'N' => 3,
        'R' => 4,
        'C' => 5,
        'P' => 6,
        'k' => 7,
        'a' => 8,
        'b' => 9,
        'n' => 10,
        'r' => 11,
        'c' => 12,
        'p' => 13,
        _ => return None,
    })
}

/// `ZobristUtils.getZobristFromBoard`：c90 方格码 = 0x33 + 0x10*y + x。
pub fn zobrist_key(grid: &Grid, red_go: bool, left_right_swap: bool) -> u64 {
    let mut zobrist = 0u64;
    for (y, row) in grid.iter().enumerate() {
        for (x, &letter) in row.iter().enumerate() {
            if letter == ' ' {
                continue;
            }
            let Some(chess) = piece_index(letter) else {
                continue;
            };
            let x = if left_right_swap { 8 - x } else { x };
            let square = 0x33 + 0x10 * y + x;
            zobrist ^= ZOBRIST_TABLE[chess * 256 + square];
        }
    }
    if red_go {
        zobrist ^= ZOBRIST_PLAYER;
    }
    zobrist
}

/// c90 方格码转 san90（如 0x33 -> "a9"）；范围外返回 None。
fn push_square(out: &mut String, code: i32) -> Option<()> {
    if !(0x33..=0xCB).contains(&code) {
        return None;
    }
    let row = (code >> 4) - 3;
    let col = (code & 0xF) - 3;
    if !(0..10).contains(&row) || !(0..9).contains(&col) {
        return None;
    }
    out.push((b'a' + col as u8) as char);
    out.push((b'0' + (9 - row) as u8) as char);
    Some(())
}

/// `ZobristUtils.getMoveFromVmove`：返回引擎坐标着法；无法解码返回 None。
pub fn move_from_vmove(vmove: i32, left_right_swap: bool) -> Option<String> {
    let mut first = vmove >> 8;
    let mut second = vmove & 255;
    if left_right_swap {
        first = first & !15 | (14 - first % 16);
        second = second & !15 | (14 - second % 16);
    }
    let mut out = String::with_capacity(4);
    push_square(&mut out, first)?;
    push_square(&mut out, second)?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_core::INIT_FEN;

    #[test]
    fn start_position_mirror_and_turn_affect_key_as_expected() {
        let grid = xq_core::fen_to_board(INIT_FEN).unwrap();
        // 初始局面左右对称，左右镜像不改变键；走子方改变键。
        let key = zobrist_key(&grid, true, false);
        assert_eq!(zobrist_key(&grid, true, true), key);
        assert_ne!(zobrist_key(&grid, false, false), key);
    }

    #[test]
    fn vmove_decodes_to_engine_coordinates() {
        // vmove 的高/低字节是 c90 方格码：h2=0xAA、e2=0xA7。
        let vmove = (0xAA << 8) | 0xA7;
        assert_eq!(move_from_vmove(vmove, false).as_deref(), Some("h2e2"));
        // 左右镜像后列号 h -> b，e 不变。
        assert_eq!(move_from_vmove(vmove, true).as_deref(), Some("b2e2"));
        assert_eq!(move_from_vmove(0, false), None);
    }
}
