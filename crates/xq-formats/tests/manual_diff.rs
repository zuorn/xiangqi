//! 棋谱 / PGN 与 Java 版的差分测试，数据来自 `tools/fixture-gen/PgnFixtureGen.java`。

use std::path::PathBuf;

use serde_json::Value;
use xq_core::{cn_to_step, fen_to_board, step_for_engine, INIT_FEN};
use xq_formats::manual::{parse_pgn_text, pgn_text, read_pgn, ChessManual, ManualRecord};

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn load_manifest() -> Value {
    let path = fixtures_dir().join("manual.json");
    let text = std::fs::read_to_string(&path).expect("read manual.json");
    serde_json::from_str(&text).expect("parse manual.json")
}

fn main_line(head: &ManualRecord) -> Vec<&ManualRecord> {
    let mut out = Vec::new();
    let mut h = head;
    while let Some(child) = h.children.get(h.next) {
        out.push(child);
        h = child;
    }
    out
}

#[test]
fn cn_moves_match_java_translate_cn_move() {
    let manifest = load_manifest();
    let cases = manifest["cnMoves"].as_array().expect("cnMoves array");
    assert!(!cases.is_empty());
    for c in cases {
        let fen = c["fen"].as_str().unwrap();
        let text = c["text"].as_str().unwrap();
        let expected = c["move"].as_str().unwrap();
        let grid = fen_to_board(fen).unwrap_or_else(|| panic!("fen {fen}"));
        let step = cn_to_step(&grid, text).unwrap_or_else(|| panic!("parse {text}"));
        assert_eq!(step_for_engine(step), expected, "{text}");
    }
}

#[test]
fn parsed_files_match_java_tree_and_saved_text() {
    let manifest = load_manifest();
    let files = manifest["files"].as_array().expect("files array");
    assert!(!files.is_empty());
    for f in files {
        let file = f["file"].as_str().unwrap();
        if let Some(err) = f["error"].as_str() {
            // Java 对 BOM 文件抛 NPE；Rust 安全跳过非法记谱，不比较树。
            assert_eq!(err, "java.lang.NullPointerException", "{file}");
            continue;
        }
        let cm = read_pgn(&fixtures_dir().join("manual").join(file))
            .unwrap_or_else(|e| panic!("{file}: {e}"));
        assert_eq!(cm.name.as_deref(), f["event"].as_str(), "{file} event");
        assert_eq!(cm.city.as_deref(), f["site"].as_str(), "{file} site");
        assert_eq!(cm.date.as_deref(), f["date"].as_str(), "{file} date");
        assert_eq!(cm.red.as_deref(), f["red"].as_str(), "{file} red");
        assert_eq!(cm.black.as_deref(), f["black"].as_str(), "{file} black");
        assert_eq!(cm.fen, f["fen"].as_str().unwrap(), "{file} fen");
        assert_eq!(
            cm.head.remark.as_deref(),
            f["headRemark"].as_str(),
            "{file} head remark"
        );

        let chain = main_line(&cm.head);
        let records = f["records"].as_array().expect("records array");
        assert_eq!(chain.len(), records.len(), "{file} record count");
        for (rec, exp) in chain.iter().zip(records) {
            assert_eq!(rec.id, exp["id"].as_i64().unwrap() as i32, "{file} id");
            assert_eq!(
                rec.score,
                exp["score"].as_i64().map(|v| v as i32),
                "{file} score"
            );
            assert_eq!(rec.mv.as_deref(), exp["move"].as_str(), "{file} move");
            assert_eq!(rec.cn.as_deref(), exp["cn"].as_str(), "{file} cn");
            assert_eq!(
                rec.remark.as_deref(),
                exp["remark"].as_str(),
                "{file} remark"
            );
        }

        let saved = f["savedText"].as_str().expect("savedText");
        assert_eq!(pgn_text(&cm), saved, "{file} saved text");

        // Java 把 null 元数据写成字面 "null"，回读会得到字符串 "null"，只比较主链。
        let reparsed = parse_pgn_text(saved);
        assert_eq!(reparsed.fen, cm.fen, "{file} reparse fen");
        let chain2 = main_line(&reparsed.head);
        assert_eq!(chain2.len(), chain.len(), "{file} reparse count");
        for (a, b) in chain2.iter().zip(&chain) {
            assert_eq!(a.id, b.id, "{file} reparse id");
            assert_eq!(a.mv, b.mv, "{file} reparse move");
            assert_eq!(a.cn, b.cn, "{file} reparse cn");
            assert_eq!(a.remark, b.remark, "{file} reparse remark");
        }
    }
}

#[test]
fn bom_file_is_parsed_safely_by_rust() {
    let manifest = load_manifest();
    let files = manifest["files"].as_array().unwrap();
    let bom = files
        .iter()
        .find(|f| f["file"].as_str() == Some("utf8-bom.pgn"))
        .expect("utf8-bom fixture");
    assert_eq!(
        bom["error"].as_str(),
        Some("java.lang.NullPointerException")
    );
    let cm = read_pgn(&fixtures_dir().join("manual").join("utf8-bom.pgn")).expect("rust read");
    assert_eq!(cm.name, None);
    let moves: Vec<_> = main_line(&cm.head)
        .iter()
        .filter_map(|r| r.mv.as_deref())
        .collect();
    assert!(moves.contains(&"h2e2"), "moves: {moves:?}");
}

#[test]
fn tree_write_matches_java_main_chain_only() {
    let manifest = load_manifest();
    let expected = manifest["treeWrite"]["text"].as_str().expect("treeWrite");

    let mut cm = ChessManual::new(INIT_FEN);
    cm.name = Some("分支测试".into());
    cm.head.remark = Some("根备注".into());
    let mut r1 = ManualRecord::new(1, Some("h2e2"), Some("炮二平五"));
    r1.remark = Some("主变".into());
    let r2 = ManualRecord::new(2, Some("h9g7"), Some("马８进７"));
    let r3 = ManualRecord::new(2, Some("b9c7"), Some("马２进３"));
    let r4 = ManualRecord::new(3, Some("b0c2"), Some("马八进七"));
    r1.children.push(r2);
    r1.children.push(r3);
    r1.children[0].children.push(r4);
    cm.head.children.push(r1);

    assert_eq!(pgn_text(&cm), expected);
}
