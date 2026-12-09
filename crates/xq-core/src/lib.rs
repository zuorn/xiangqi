//! 象棋规则内核。棋盘约定与 Java 版一致：
//! 10 行 x 9 列，`grid[row][col]`，红方大写、黑方小写，空格为 `' '`。
//! 引擎着法格式为 `a0a1`（列 a-i + 行 9-0，行号自下而上）。

mod board;
mod moves;
mod notation;

pub use board::{
    board_to_fen, fen_to_board, in_bounds, init_board, is_red, is_reverse, validate_board, Grid,
    Point, Step, EMPTY, INIT_FEN,
};
pub use moves::{
    apply_move, can_go, hanging_pieces, is_jiang, is_sha, legal_targets, move_danger, move_hints,
    step_for_board, step_for_engine, tactic_list, threatened_pieces, try_move, MoveError, MoveHint,
    MoveOutcome,
};
pub use notation::{cn_to_step, translate, translate_pv};
