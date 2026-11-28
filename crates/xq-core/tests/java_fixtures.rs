//! 与 Java 版规则内核的差分对拍测试。
//! fixtures 由 tools/fixture-gen/generate.sh 生成（Java 21 + 现有源码）。

use serde::Deserialize;
use xq_core::{
    board_to_fen, fen_to_board, is_jiang, is_reverse, is_sha, step_for_board, step_for_engine,
    tactic_list, translate, validate_board, Grid,
};

#[derive(Deserialize)]
struct Fixtures {
    positions: Vec<PositionFixture>,
    translations: Vec<TranslationFixture>,
}

#[derive(Deserialize)]
struct PositionFixture {
    name: String,
    fen: String,
    rows: Vec<String>,
    reversed: bool,
    valid: bool,
    #[serde(rename = "jiangRed")]
    jiang_red: bool,
    #[serde(rename = "jiangBlack")]
    jiang_black: bool,
    #[serde(rename = "shaRed")]
    sha_red: bool,
    #[serde(rename = "shaBlack")]
    sha_black: bool,
    #[serde(rename = "tacticsRed")]
    tactics_red: Vec<String>,
    #[serde(rename = "tacticsBlack")]
    tactics_black: Vec<String>,
}

#[derive(Deserialize)]
struct TranslationFixture {
    name: String,
    fen: String,
    moves: Vec<String>,
    cn: Vec<String>,
    #[serde(rename = "finalFen")]
    final_fen: String,
}

fn fixtures() -> Fixtures {
    serde_json::from_str(include_str!("fixtures/java-core.json")).expect("fixtures parse")
}

fn grid_rows(grid: &Grid) -> Vec<String> {
    grid.iter().map(|row| row.iter().collect::<String>()).collect()
}

fn sorted_tactics(grid: &Grid, red: bool) -> Vec<String> {
    let mut v: Vec<String> = tactic_list(grid, red)
        .iter()
        .map(|&s| step_for_engine(s))
        .collect();
    v.sort();
    v
}

#[test]
fn positions_match_java() {
    let fx = fixtures();
    assert!(!fx.positions.is_empty(), "fixtures should not be empty");
    for p in &fx.positions {
        let grid = fen_to_board(&p.fen).unwrap_or_else(|| panic!("{}: fen parse failed", p.name));
        assert_eq!(grid_rows(&grid), p.rows, "{}: rows", p.name);
        assert_eq!(is_reverse(&p.fen), p.reversed, "{}: reversed", p.name);
        assert_eq!(validate_board(&grid), p.valid, "{}: valid", p.name);
        assert_eq!(is_jiang(&grid, true), p.jiang_red, "{}: jiang red", p.name);
        assert_eq!(is_jiang(&grid, false), p.jiang_black, "{}: jiang black", p.name);
        assert_eq!(is_sha(&grid, true), p.sha_red, "{}: sha red", p.name);
        assert_eq!(is_sha(&grid, false), p.sha_black, "{}: sha black", p.name);
        assert_eq!(sorted_tactics(&grid, true), p.tactics_red, "{}: tactics red", p.name);
        assert_eq!(
            sorted_tactics(&grid, false),
            p.tactics_black,
            "{}: tactics black",
            p.name
        );
        if !p.reversed {
            assert_eq!(
                board_to_fen(&grid, None),
                p.fen.split(' ').next().unwrap(),
                "{}: fen roundtrip",
                p.name
            );
        }
    }
}

#[test]
fn translations_match_java() {
    let fx = fixtures();
    assert!(!fx.translations.is_empty(), "fixtures should not be empty");
    for t in &fx.translations {
        let mut grid = fen_to_board(&t.fen).expect("fixture fen parses");
        let mut cns = Vec::new();
        for mv in &t.moves {
            cns.push(translate(&grid, mv, false));
            let step = step_for_board(mv).unwrap_or_else(|| panic!("{}: parse {mv}", t.name));
            let (r1, c1) = (step.start.y as usize, step.start.x as usize);
            let (r2, c2) = (step.end.y as usize, step.end.x as usize);
            grid[r2][c2] = grid[r1][c1];
            grid[r1][c1] = ' ';
        }
        assert_eq!(cns, t.cn, "{}: cn", t.name);
        assert_eq!(board_to_fen(&grid, None), t.final_fen, "{}: final fen", t.name);
    }
}
