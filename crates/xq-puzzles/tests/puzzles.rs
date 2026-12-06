//! 题库数据校验：把 `web/src/data/puzzles.json` 里的每道题在规则内核上重放一遍，
//! 确保 App 里照着答案走能走到绝杀（不会出现“答案走不通”的数据）。

use serde_json::Value;
use xq_core::{fen_to_board, is_jiang, is_red, step_for_board, try_move};

#[test]
fn every_puzzle_replays_to_checkmate() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../web/src/data/puzzles.json");
    let text = std::fs::read_to_string(path).expect("读取题库 JSON");
    let file: Value = serde_json::from_str(&text).expect("解析题库 JSON");

    let puzzles = file["puzzles"].as_array().expect("puzzles 数组");
    assert!(!puzzles.is_empty(), "题库不应为空");

    let mut ids = std::collections::HashSet::new();
    for puzzle in puzzles {
        let id = puzzle["id"].as_str().expect("id");
        assert!(ids.insert(id.to_string()), "题目 id 重复：{id}");

        let fen = puzzle["fen"].as_str().expect("fen");
        let side = puzzle["side"].as_str().expect("side");
        let mate = puzzle["mate"].as_u64().expect("mate");
        let moves: Vec<String> = puzzle["moves"]
            .as_array()
            .expect("moves")
            .iter()
            .map(|m| m.as_str().unwrap().to_string())
            .collect();

        assert!(
            (moves.len() as u64) == mate * 2 - 1,
            "{id} 着数 {} 与 mate={mate} 不一致",
            moves.len()
        );

        let mut grid = fen_to_board(fen).unwrap_or_else(|| panic!("{id} FEN 解析失败：{fen}"));
        let mut red = side == "red";
        let start_red = red;

        // 题面：轮到自己走，且自己没有被将（题面干净）
        assert!(!is_jiang(&grid, red), "{id} 题面开局就被将军");

        for (i, mv) in moves.iter().enumerate() {
            let step = step_for_board(mv).unwrap_or_else(|| panic!("{id} 着法非法：{mv}"));
            let (fy, fx) = (step.start.y as usize, step.start.x as usize);
            let piece = grid[fy][fx];
            assert!(
                piece != ' ' && is_red(piece) == red,
                "{id} 第 {} 步 {mv} 不是轮到的一方走子",
                i + 1
            );
            let (next, outcome) = try_move(&grid, step.start, step.end)
                .unwrap_or_else(|e| panic!("{id} 第 {} 步 {mv} 在规则上走不通：{e:?}", i + 1));
            grid = next;
            red = !red;
            if i == moves.len() - 1 {
                assert!(outcome.check, "{id} 末着没有将军");
                assert!(outcome.mate, "{id} 末着不是绝杀");
            } else {
                assert!(!outcome.mate, "{id} 第 {} 步就绝杀了，与 mate 数不符", i + 1);
            }
        }

        // 末着之后轮到防守方，且已被绝杀
        assert!(is_jiang(&grid, red), "{id} 绝杀后防守方没有被将军");
        assert_eq!(red, !start_red, "{id} 行棋方交替异常");
    }
}
