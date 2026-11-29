//! PGN 读写，语义与 `PgnChessManualImpl` 一致（编码探测、标签、中文/ICCS 着法）。

use std::path::Path;

use xq_core::INIT_FEN;

use super::{translate_cn_main_line, translate_iccs, ChessManual, ManualRecord};

/// Java `String.trim`：去掉两端码点 <= U+0020 的字符。
fn java_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c <= ' ')
}

/// Java `Character.isWhitespace`（不含 NBSP 等非断行空格）。
fn java_is_whitespace(c: char) -> bool {
    matches!(
        c,
        '\t' | '\n' | '\u{0B}' | '\u{0C}' | '\r' | '\u{1C}'..='\u{1F}' | ' '
    ) || matches!(
        c,
        '\u{1680}'
            | '\u{2000}'..='\u{2006}'
            | '\u{2008}'..='\u{200A}'
            | '\u{2028}'
            | '\u{2029}'
            | '\u{205F}'
            | '\u{3000}'
    )
}

/// Java `Character.isDigit` 在 PGN 中会遇到的数字（ASCII 与全角）。
fn is_java_digit(c: char) -> bool {
    c.is_ascii_digit() || ('０'..='９').contains(&c)
}

/// 对应 `split("\\R")`：任意 Unicode 换行，末尾空串按 Java 语义丢弃。
fn split_lines(text: &str) -> Vec<&str> {
    if text.is_empty() {
        return vec![""];
    }
    let mut lines = Vec::new();
    let mut start = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        let end = match c {
            '\r' => {
                let mut end = i + 1;
                if let Some(&(j, '\n')) = chars.peek() {
                    chars.next();
                    end = j + 1;
                }
                Some(end)
            }
            '\n' | '\u{85}' | '\u{2028}' | '\u{2029}' => Some(i + c.len_utf8()),
            _ => None,
        };
        if let Some(end) = end {
            lines.push(&text[start..i]);
            start = end;
        }
    }
    lines.push(&text[start..]);
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines
}

/// CJK 占比判定，对应 `isValidChineseContent`：按 UTF-16 码元计数。
fn is_valid_chinese_content(content: &str) -> bool {
    let units: Vec<u16> = content.encode_utf16().collect();
    let total = units.len().min(1000);
    let chinese = units[..total]
        .iter()
        .filter(|&&u| matches!(u, 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0x3400..=0x4DBF))
        .count();
    let ratio = chinese as f64 / total as f64;
    let garbled = units[..units.len().min(500)]
        .iter()
        .filter(|&&u| u == 0x3F || u == 0xFFFD)
        .count();
    ratio > 0.05 || garbled <= 10
}

/// 编码探测：BOM 优先（保留 BOM 字符），否则 UTF-8 → GBK → ISO-8859-1，最后回退 UTF-8。
pub(crate) fn decode_pgn(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return encoding_rs::UTF_8.decode_without_bom_handling(bytes).0.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return encoding_rs::UTF_16BE.decode_without_bom_handling(bytes).0.into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return encoding_rs::UTF_16LE.decode_without_bom_handling(bytes).0.into_owned();
    }
    let utf8 = encoding_rs::UTF_8.decode_without_bom_handling(bytes).0.into_owned();
    if is_valid_chinese_content(&utf8) {
        return utf8;
    }
    let gbk = encoding_rs::GBK.decode_without_bom_handling(bytes).0.into_owned();
    if is_valid_chinese_content(&gbk) {
        return gbk;
    }
    let latin1: String = bytes.iter().map(|&b| b as char).collect();
    if is_valid_chinese_content(&latin1) {
        return latin1;
    }
    utf8
}

fn is_iccs(token_lower: &str) -> bool {
    let b: Vec<char> = token_lower.chars().collect();
    let file = |c: char| matches!(c, 'a'..='i');
    let rank = |c: char| c.is_ascii_digit();
    match b.len() {
        4 => file(b[0]) && rank(b[1]) && file(b[2]) && rank(b[3]),
        5 => file(b[0]) && rank(b[1]) && b[2] == '-' && file(b[3]) && rank(b[4]),
        _ => false,
    }
}

/// 解析 PGN 文本，对应 `PgnChessManualImpl.getChessManualFromText`。
pub fn parse_pgn_text(text: &str) -> ChessManual {
    let mut cm = ChessManual::new("");
    let lines = split_lines(text);
    let mut format = String::from("Chinese");
    let mut i = 0;
    while i < lines.len() {
        let line = java_trim(lines[i]);
        if line.is_empty() {
            i += 1;
            continue;
        }
        if !line.starts_with('[') {
            break;
        }
        if let (Some(sp), Some(q1), Some(q2)) = (line.find(' '), line.find('"'), line.rfind('"')) {
            if sp > 1 && q1 > sp && q2 > q1 {
                let tag = java_trim(&line[1..sp]);
                let val = &line[q1 + 1..q2];
                match tag {
                    "Event" => cm.name = Some(val.to_string()),
                    "Site" => cm.city = Some(val.to_string()),
                    "Date" => cm.date = Some(val.to_string()),
                    "Red" => cm.red = Some(val.to_string()),
                    "Black" => cm.black = Some(val.to_string()),
                    "FEN" => cm.fen = val.to_string(),
                    "Format" => format = val.to_string(),
                    _ => {}
                }
            }
        }
        i += 1;
    }

    let mut move_text = String::new();
    for line in &lines[i..] {
        move_text.push_str(line);
        move_text.push('\n');
    }

    let s: Vec<char> = move_text.chars().collect();
    let mut idx = 0;
    let mut spine: Vec<ManualRecord> = Vec::new();
    while idx < s.len() {
        let c = s[idx];
        if java_is_whitespace(c) {
            idx += 1;
            continue;
        }
        if c == '{' {
            let Some(end) = s[idx + 1..].iter().position(|&x| x == '}').map(|p| p + idx + 1) else {
                break;
            };
            let raw: String = s[idx + 1..end].iter().collect();
            let remark = java_trim(&raw).to_string();
            match spine.last_mut() {
                Some(last) => last.remark = Some(remark),
                None => cm.head.remark = Some(remark),
            }
            idx = end + 1;
            continue;
        }
        if is_java_digit(c) {
            if let Some(dot) = s[idx..].iter().position(|&x| x == '.').map(|p| p + idx) {
                idx = dot + 1;
                continue;
            }
        }
        let start = idx;
        while idx < s.len() {
            let ch = s[idx];
            if java_is_whitespace(ch) || ch == '{' || ch == '}' {
                break;
            }
            idx += 1;
        }
        if idx <= start {
            idx += 1;
            continue;
        }
        let token: String = s[start..idx].iter().collect();
        let t = java_trim(&token);
        if t.is_empty() {
            continue;
        }
        if matches!(t, "1-0" | "0-1" | "1/2-1/2" | "*") {
            break;
        }
        let lower = t.to_ascii_lowercase();
        let id = spine.last().map(|r| r.id).unwrap_or(0) + 1;
        if is_iccs(&lower) || format == "ICCS" {
            let norm = lower.replace('-', "");
            spine.push(ManualRecord::new(id, Some(&norm), Some("")));
        } else if format == "Chinese" {
            spine.push(ManualRecord::new(id, Some(""), Some(&t)));
        }
    }

    let mut nested: Option<ManualRecord> = None;
    for mut rec in spine.into_iter().rev() {
        if let Some(child) = nested.take() {
            rec.children.push(child);
        }
        rec.next = 0;
        nested = Some(rec);
    }
    if let Some(first) = nested {
        cm.head.children.push(first);
    }

    if cm.fen.is_empty() {
        cm.fen = INIT_FEN.to_string();
    }
    if cm.fen.contains(" r ") {
        cm.fen = cm.fen.replace(" r ", " w ");
    }
    if format == "Chinese" {
        translate_cn_main_line(&mut cm);
    } else if format == "ICCS" {
        translate_iccs(&mut cm);
    }
    cm
}

/// 按 Java `saveChessManual` 的固定版式写出文本；行分隔符固定 `\r\n`。
pub fn pgn_text(cm: &ChessManual) -> String {
    const SEP: &str = "\r\n";
    let mut sb = String::new();
    sb.push_str("[Game \"Chinese Chess\"]");
    sb.push_str(SEP);
    sb.push_str(&format!(
        "[Event \"{}\"]",
        cm.name.as_deref().unwrap_or("null")
    ));
    sb.push_str(SEP);
    sb.push_str(&format!(
        "[Site \"{}\"]",
        cm.city.as_deref().unwrap_or("null")
    ));
    sb.push_str(SEP);
    sb.push_str(&format!(
        "[Date \"{}\"]",
        cm.date.as_deref().unwrap_or("null")
    ));
    sb.push_str(SEP);
    sb.push_str(&format!(
        "[Red \"{}\"]",
        cm.red.as_deref().unwrap_or("null")
    ));
    sb.push_str(SEP);
    sb.push_str(&format!(
        "[Black \"{}\"]",
        cm.black.as_deref().unwrap_or("null")
    ));
    sb.push_str(SEP);
    sb.push_str("[Result \"*\"]");
    sb.push_str(SEP);
    sb.push_str("[FEN \"");
    sb.push_str(&cm.fen);
    sb.push_str("\"]");
    sb.push_str(SEP);
    sb.push_str("[Format \"Chinese\"]");
    sb.push_str(SEP);

    if let Some(r) = &cm.head.remark {
        if !r.is_empty() {
            sb.push('{');
            sb.push_str(r);
            sb.push('}');
            sb.push_str(SEP);
        }
    }
    sb.push_str(SEP);
    let mut h = &cm.head;
    while let Some(child) = h.children.get(h.next) {
        h = child;
        let p = h.id;
        if p % 2 == 1 {
            sb.push_str(&format!("{}. ", (p + 1) / 2));
        } else {
            sb.push_str("    ");
        }
        sb.push_str(h.cn.as_deref().unwrap_or("null"));
        sb.push(' ');
        if let Some(r) = &h.remark {
            if !r.is_empty() {
                sb.push('{');
                sb.push_str(r);
                sb.push('}');
            }
        }
        sb.push_str(SEP);
    }
    sb.push('*');
    sb
}

pub fn read_pgn(path: &Path) -> Result<ChessManual, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    Ok(parse_pgn_text(&decode_pgn(&bytes)))
}

pub fn save_pgn(cm: &ChessManual, path: &Path) -> Result<(), String> {
    std::fs::write(path, pgn_text(cm)).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FEN: &str =
        "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

    #[test]
    fn parses_chinese_manual_with_tags_and_remarks() {
        let text = concat!(
            "[Game \"Chinese Chess\"]\n",
            "[Event \"测试\"]\n",
            "[Site \"北京\"]\n",
            "[Date \"2026-11-29\"]\n",
            "[Red \"甲\"]\n",
            "[Black \"乙\"]\n",
            "[Format \"Chinese\"]\n",
            "\n",
            "{开局备注}\n",
            "1. 炮二平五 {中炮}\n",
            "    马８进７ \n",
            "*",
        );
        let cm = parse_pgn_text(text);
        assert_eq!(cm.name.as_deref(), Some("测试"));
        assert_eq!(cm.city.as_deref(), Some("北京"));
        assert_eq!(cm.date.as_deref(), Some("2026-11-29"));
        assert_eq!(cm.red.as_deref(), Some("甲"));
        assert_eq!(cm.black.as_deref(), Some("乙"));
        assert_eq!(cm.fen, INIT_FEN);
        assert_eq!(cm.head.remark.as_deref(), Some("开局备注"));

        let m1 = &cm.head.children[0];
        assert_eq!(m1.id, 1);
        assert_eq!(m1.cn.as_deref(), Some("炮二平五"));
        assert_eq!(m1.mv.as_deref(), Some("h2e2"));
        assert_eq!(m1.remark.as_deref(), Some("中炮"));
        let m2 = &m1.children[0];
        assert_eq!(m2.id, 2);
        assert_eq!(m2.cn.as_deref(), Some("马８进７"));
        assert_eq!(m2.mv.as_deref(), Some("h9g7"));
        assert!(m2.children.is_empty());
    }

    #[test]
    fn parses_iccs_moves_and_translates_to_chinese() {
        let text = "[Format \"ICCS\"]\n\n1. h2e2 h9g7 *\n";
        let cm = parse_pgn_text(text);
        let m1 = &cm.head.children[0];
        assert_eq!(m1.mv.as_deref(), Some("h2e2"));
        assert_eq!(m1.cn.as_deref(), Some("炮二平五"));
        let m2 = &m1.children[0];
        assert_eq!(m2.mv.as_deref(), Some("h9g7"));
        assert_eq!(m2.cn.as_deref(), Some("马８进７"));
    }

    #[test]
    fn ascii_digit_notation_translates() {
        // ASCII 数字转成全角数字后按 Java 语义视为黑方。
        let text = "[Format \"Chinese\"]\n\n1. 炮2平5 *\n";
        let cm = parse_pgn_text(text);
        assert_eq!(cm.head.children[0].mv.as_deref(), Some("b7e7"));
    }

    #[test]
    fn missing_fen_uses_init_fen_and_r_side_is_normalized() {
        let cm = parse_pgn_text("[Format \"Chinese\"]\n\n1. 炮二平五 *\n");
        assert_eq!(cm.fen, INIT_FEN);

        let black_first = format!(
            "[FEN \"rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR r - - 0 1\"]\n[Format \"Chinese\"]\n\n1. 炮二平五 *\n"
        );
        let cm = parse_pgn_text(&black_first);
        assert!(cm.fen.contains(" w "));
    }

    #[test]
    fn result_token_ends_scanning() {
        let cm = parse_pgn_text("[Format \"Chinese\"]\n\n1. 炮二平五 * 马８进７\n");
        let m1 = &cm.head.children[0];
        assert!(m1.children.is_empty());
    }

    #[test]
    fn gbk_bytes_are_detected_after_utf8_fails() {
        let text = concat!(
            "[Event \"中文字符编码检测测试内容较长一些\"]\n",
            "[Site \"北京\"]\n\n",
            "1. 炮二平五 马８进７ 车一进一 车９进１ ",
            "炮八进四 马２进３ 兵七进一 卒７进１ *\n",
        );
        let (bytes, _, had_errors) = encoding_rs::GBK.encode(text);
        assert!(!had_errors);
        assert_eq!(decode_pgn(&bytes), text);
        let cm = parse_pgn_text(&decode_pgn(&bytes));
        assert_eq!(cm.name.as_deref(), Some("中文字符编码检测测试内容较长一些"));
    }

    #[test]
    fn bom_is_preserved_like_java() {
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice(b"[Event \"x\"]\n1. h2e2 h9g7 *\n");
        let text = decode_pgn(&bytes);
        assert!(text.starts_with('\u{feff}'));
        // Java 行为：BOM 行不以 '[' 开头，标签整段不被识别，标签文本被当作中文着法节点。
        let cm = parse_pgn_text(&text);
        assert_eq!(cm.name, None);
        let junk = &cm.head.children[0];
        assert_eq!(junk.cn.as_deref(), Some("\u{feff}[Event"));
        assert_eq!(junk.mv.as_deref(), Some(""));
        assert_eq!(junk.children[0].children[0].mv.as_deref(), Some("h2e2"));
    }

    #[test]
    fn utf16le_bom_decodes_with_bom_char() {
        let mut bytes = vec![0xFF, 0xFE];
        for u in "中".encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        assert_eq!(decode_pgn(&bytes), "\u{feff}中");
    }

    #[test]
    fn plain_ascii_is_valid_utf8() {
        let text = format!("[FEN \"{FEN}\"]\n\n1. h2e2 *\n");
        assert_eq!(decode_pgn(text.as_bytes()), text);
    }
}
