use serde::Serialize;
use xq_core::{
    board_to_fen, fen_to_board, hanging_pieces, in_bounds, is_red, move_hints as core_move_hints,
    step_for_board, try_move, Grid, MoveError, Point, INIT_FEN,
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameState {
    pub(crate) fen: String,
    pub(crate) red_go: bool,
    pub(crate) rows: Vec<String>,
}

impl GameState {
    pub(crate) fn from_grid(grid: &Grid, red_go: bool) -> Self {
        Self {
            fen: board_to_fen(grid, Some(red_go)),
            red_go,
            rows: rows_of(grid),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveResult {
    fen: String,
    red_go: bool,
    rows: Vec<String>,
    captured: Option<char>,
    check: bool,
    mate: bool,
}

fn rows_of(grid: &Grid) -> Vec<String> {
    grid.iter().map(|row| row.iter().collect()).collect()
}

fn side_to_move(fen: &str) -> bool {
    !matches!(fen.split_whitespace().nth(1), Some("b"))
}

fn parse_fen(fen: &str) -> Result<(Grid, bool), String> {
    let grid = fen_to_board(fen).ok_or("bad_fen")?;
    Ok((grid, side_to_move(fen)))
}

#[tauri::command]
pub fn new_game(fen: Option<String>) -> Result<GameState, String> {
    let fen = fen.unwrap_or_else(|| INIT_FEN.to_string());
    let (grid, red_go) = parse_fen(&fen)?;
    Ok(GameState {
        fen: board_to_fen(&grid, Some(red_go)),
        red_go,
        rows: rows_of(&grid),
    })
}

#[tauri::command]
pub fn play_move(fen: String, mv: String) -> Result<MoveResult, String> {
    let (grid, red_go) = parse_fen(&fen)?;
    let step = step_for_board(&mv).ok_or("bad_move")?;
    let (r1, c1) = (step.start.y as usize, step.start.x as usize);
    let piece = grid[r1][c1];
    if piece == ' ' || is_red(piece) != red_go {
        return Err("illegal".into());
    }
    let (next, outcome) = try_move(&grid, step.start, step.end).map_err(|e| match e {
        MoveError::Illegal => "illegal",
        MoveError::SelfCheck => "self_check",
    })?;
    let next_red = !red_go;
    Ok(MoveResult {
        fen: board_to_fen(&next, Some(next_red)),
        red_go: next_red,
        rows: rows_of(&next),
        captured: (outcome.captured != ' ').then_some(outcome.captured),
        check: outcome.check,
        mate: outcome.mate,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreatPoint {
    x: i32,
    y: i32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreatResult {
    threatened: Vec<ThreatPoint>,
}

#[tauri::command]
pub fn threats(fen: String) -> Result<ThreatResult, String> {
    let (grid, red_go) = parse_fen(&fen)?;
    // 只返回“受威胁且无保护”的棋子：有子保护的受攻棋子吃回去不亏，不打红晕。
    let threatened = hanging_pieces(&grid, red_go)
        .into_iter()
        .map(|p| ThreatPoint { x: p.x, y: p.y })
        .collect();
    Ok(ThreatResult { threatened })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveHintPoint {
    x: i32,
    y: i32,
    capture: Option<char>,
    danger: u8,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveHintResult {
    hints: Vec<MoveHintPoint>,
}

/// 选中棋子后的落点提示：合法落点 + 每个落点走进去会被吃的程度（0 安全 / 1 交换 / 2 亏子）。
#[tauri::command]
pub fn move_hints(fen: String, from_x: i32, from_y: i32) -> Result<MoveHintResult, String> {
    let (grid, red_go) = parse_fen(&fen)?;
    let from = Point::new(from_x, from_y);
    if !in_bounds(from) {
        return Err("bad_from".into());
    }
    let piece = grid[from_y as usize][from_x as usize];
    // 只给轮到走棋的一方提示；点到敌方棋子时返回空表。
    if piece == ' ' || is_red(piece) != red_go {
        return Ok(MoveHintResult { hints: Vec::new() });
    }
    let hints = core_move_hints(&grid, from)
        .into_iter()
        .map(|h| MoveHintPoint {
            x: h.x,
            y: h.y,
            capture: h.captured,
            danger: h.danger,
        })
        .collect();
    Ok(MoveHintResult { hints })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_game_defaults_to_initial_position() {
        let state = new_game(None).unwrap();
        assert!(state.red_go);
        assert_eq!(state.rows[0], "rnbakabnr");
        assert_eq!(state.rows[9], "RNBAKABNR");
        assert_eq!(state.fen, INIT_FEN);
    }

    #[test]
    fn new_game_rejects_bad_fen() {
        assert_eq!(new_game(Some("8/9/9/9/9/9/9/9/9/9".into())).unwrap_err(), "bad_fen");
    }

    #[test]
    fn play_move_advances_turn_and_returns_rows() {
        let state = new_game(None).unwrap();
        let result = play_move(state.fen, "h2e2".into()).unwrap();
        assert!(!result.red_go);
        assert_eq!(result.rows[7], " C  C    ");
        assert_eq!(
            result.fen,
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1"
        );
        assert_eq!(result.captured, None);
        assert!(!result.check);
        assert!(!result.mate);
    }

    #[test]
    fn play_move_rejects_piece_of_side_not_to_move() {
        let state = new_game(None).unwrap();
        let black_turn = play_move(state.fen, "h2e2".into()).unwrap();
        assert_eq!(
            play_move(black_turn.fen.clone(), "h0g2".into()).unwrap_err(),
            "illegal"
        );
        assert_eq!(
            play_move(black_turn.fen, "h2e2".into()).unwrap_err(),
            "illegal"
        );
    }

    #[test]
    fn play_move_rejects_self_check() {
        let fen = "4k4/9/9/9/9/4R4/9/9/9/4K4 w - - 0 1";
        assert_eq!(play_move(fen.into(), "e4d4".into()).unwrap_err(), "self_check");
    }

    #[test]
    fn play_move_reports_capture_and_check() {
        let fen = "4k4/9/9/9/9/9/9/9/3K5/4rR3 w - - 0 1";
        let result = play_move(fen.into(), "f0e0".into()).unwrap();
        assert_eq!(result.captured, Some('r'));
        assert!(result.check);
        assert!(!result.mate);
    }

    #[test]
    fn play_move_reports_mate() {
        let fen = "R2k5/9/9/9/9/9/9/9/3R5/4K4 w - - 0 1";
        let result = play_move(fen.into(), "a9b9".into()).unwrap();
        assert!(result.check);
        assert!(result.mate);
    }
}
