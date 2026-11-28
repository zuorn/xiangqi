//! 与 Java 内核的差分对拍：Zobrist/vmove/XQB 键与三种本地库查询结果。

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;
use xq_core::fen_to_board;
use xq_formats::{move_from_vmove, xqb_key, zobrist_key, BookEntry, LocalBook, LocalBooks, MoveRule};

fn fixtures_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn load_json() -> Value {
    let text = fs::read_to_string(fixtures_dir().join("java-books.json")).unwrap();
    serde_json::from_str(&text).unwrap()
}

fn grid(fen: &str) -> xq_core::Grid {
    fen_to_board(fen).unwrap()
}

fn hit_move(entry: &BookEntry) -> String {
    format!(
        "{} {} {} {}/{}/{} {:?} {}",
        entry.mv, entry.score, entry.win_rate, entry.win, entry.draw, entry.lost, entry.note, entry.source
    )
}

fn expected_move(hit: &Value) -> String {
    format!(
        "{} {} {} {}/{}/{} {:?} {}",
        hit["move"].as_str().unwrap(),
        hit["score"].as_i64().unwrap(),
        hit["winRate"].as_f64().unwrap(),
        hit["win"].as_i64().unwrap(),
        hit["draw"].as_i64().unwrap(),
        hit["lost"].as_i64().unwrap(),
        hit["note"].as_str(),
        hit["source"].as_str().unwrap()
    )
}

fn assert_hits(actual: &[BookEntry], expected: &Value) {
    let expected = expected.as_array().unwrap();
    let actual: Vec<String> = actual.iter().map(hit_move).collect();
    let expected: Vec<String> = expected.iter().map(expected_move).collect();
    assert_eq!(actual, expected);
}

#[test]
fn zobrist_keys_match_java() {
    let json = load_json();
    for pos in json["zobrist"].as_array().unwrap() {
        let fen = pos["fen"].as_str().unwrap();
        let red_go = pos["redGo"].as_bool().unwrap();
        let g = grid(fen);
        assert_eq!(
            zobrist_key(&g, red_go, false),
            pos["key"].as_str().unwrap().parse::<u64>().unwrap(),
            "normal key {}",
            pos["name"].as_str().unwrap()
        );
        assert_eq!(
            zobrist_key(&g, red_go, true),
            pos["swapped"].as_str().unwrap().parse::<u64>().unwrap(),
            "swapped key {}",
            pos["name"].as_str().unwrap()
        );
    }
}

#[test]
fn vmove_decoding_matches_java() {
    let json = load_json();
    for vector in json["vmove"].as_array().unwrap() {
        let vmove = vector["vmove"].as_i64().unwrap() as i32;
        let swapped = vector["swapped"].as_bool().unwrap();
        assert_eq!(
            move_from_vmove(vmove, swapped).as_deref(),
            Some(vector["move"].as_str().unwrap()),
            "vmove {vmove} swapped {swapped}"
        );
    }
}

#[test]
fn xqb_key_encoding_matches_java() {
    let json = load_json();
    let positions = json["books"][0]["positions"].as_array().unwrap();
    for (key_info, pos) in json["xqbKeys"].as_array().unwrap().iter().zip(positions) {
        assert_eq!(key_info["name"], pos["name"]);
        let g = grid(pos["fen"].as_str().unwrap());
        let red_go = pos["redGo"].as_bool().unwrap();
        let key = xqb_key(&g, red_go);
        let hex: String = key.key.iter().map(|b| format!("{b:02X}")).collect();
        assert_eq!(hex, key_info["hex"].as_str().unwrap(), "{}", pos["name"]);
        assert_eq!(key.mirror_ud, key_info["mirrorUd"].as_bool().unwrap());
        assert_eq!(key.mirror_lr, key_info["mirrorLr"].as_bool().unwrap());
    }
}

#[test]
fn local_books_match_java() {
    let json = load_json();
    for book in json["books"].as_array().unwrap() {
        let file = book["file"].as_str().unwrap();
        let mut local = LocalBook::open(&fixtures_dir().join(file)).unwrap();
        for pos in book["positions"].as_array().unwrap() {
            let g = grid(pos["fen"].as_str().unwrap());
            let red_go = pos["redGo"].as_bool().unwrap();
            let best_score = local.query(&g, red_go, MoveRule::BestScore);
            assert_hits(&best_score, &pos["bestScore"]);
            let best_winrate = local.query(&g, red_go, MoveRule::BestWinrate);
            assert_hits(&best_winrate, &pos["bestWinrate"]);
        }
    }
}

#[test]
fn merged_books_follow_configured_order() {
    let json = load_json();
    let merged = json["merged"].as_array().unwrap();
    let files: Vec<String> = merged[0]["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f.as_str().unwrap().to_string())
        .collect();
    let paths: Vec<String> = files
        .iter()
        .map(|f| fixtures_dir().join(f).to_string_lossy().into_owned())
        .collect();
    let (mut books, errors) = LocalBooks::reopen(&paths);
    assert!(errors.is_empty(), "{errors:?}");
    for pos in merged {
        let g = grid(pos["fen"].as_str().unwrap());
        let red_go = pos["redGo"].as_bool().unwrap();
        let hits = books.query(&g, red_go, false, MoveRule::BestScore);
        assert_hits(&hits, &pos["bestScore"]);
        assert!(books.query(&g, red_go, true, MoveRule::BestScore).is_empty());
    }
}
