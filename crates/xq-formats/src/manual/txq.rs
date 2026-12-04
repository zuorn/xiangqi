//! TXQ 棋谱序列化（Rust 侧自包含格式）。
//!
//! Java 原版 `.txq` 是 JDK 序列化（`ObjectOutputStream`），Rust 侧无法直接写。
//! 这里用 UTF-8 文本做自包含存档：头部记录元数据与起始 FEN，正文按深度优先
//! 记录节点（引擎坐标 / 中文记谱 / 注释 / 子节点层级），可由本程序读回。

use std::path::Path;

use super::{ChessManual, ManualRecord};

const MAGIC: &str = "RCHESS TXQ 1";

/// 把棋谱序列化为文本。
pub fn txq_text(cm: &ChessManual) -> String {
    let mut out = String::new();
    out.push_str(MAGIC);
    out.push('\n');
    push_meta(&mut out, "Event", cm.name.as_deref());
    push_meta(&mut out, "Site", cm.city.as_deref());
    push_meta(&mut out, "Date", cm.date.as_deref());
    push_meta(&mut out, "Red", cm.red.as_deref());
    push_meta(&mut out, "Black", cm.black.as_deref());
    out.push_str(&format!("FEN {}\n", cm.fen));
    write_node(&mut out, &cm.head, 0);
    out
}

fn push_meta(out: &mut String, tag: &str, value: Option<&str>) {
    if let Some(v) = value.filter(|s| !s.is_empty()) {
        out.push_str(&format!("{tag} {}\n", escape(v)));
    }
}

/// DFS 写出：每节点一行 `深度 | 引擎着法 | 中文记谱 | 注释`；根节点着法为空。
fn write_node(out: &mut String, rec: &ManualRecord, depth: usize) {
    let mv = rec.mv.as_deref().unwrap_or("");
    let cn = rec.cn.as_deref().unwrap_or("");
    let remark = rec.remark.as_deref().unwrap_or("");
    out.push_str(&format!(
        "{depth}|{}|{}|{}\n",
        escape(mv),
        escape(cn),
        escape(remark)
    ));
    for child in &rec.children {
        write_node(out, child, depth + 1);
    }
}

/// 与 `ChessManual.head` 一致：根节点占位，子节点挂在其后。
fn restored_head(children: Vec<ManualRecord>) -> ManualRecord {
    ManualRecord {
        id: 0,
        score: Some(0),
        mv: None,
        cn: Some("开始局面".to_string()),
        remark: None,
        next: 0,
        children,
    }
}

fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('|', "\\|").replace('\n', "\\n")
}

fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some(other) => out.push(other),
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// 按转义规则切分单个字段（`\` 为转义符，`|` 为分隔符）。
fn split_fields(line: &str) -> Vec<String> {
    let mut fields: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => cur.push('\n'),
                Some(other) => cur.push(other),
                None => cur.push('\\'),
            }
        } else if c == '|' {
            fields.push(std::mem::take(&mut cur));
        } else {
            cur.push(c);
        }
    }
    fields.push(cur);
    fields
}

/// 解析本程序写出的 TXQ 文本，与 `txq_text` 往返。
pub fn parse_txq_text(text: &str) -> Result<ChessManual, String> {
    let mut lines = text.lines();
    let magic = lines.next().ok_or_else(|| "bad_txq".to_string())?;
    if magic != MAGIC {
        return Err("bad_txq".into());
    }

    let mut cm = ChessManual::new("");
    // 节点按「当前父节点」挂载；先用占位根承载第一层子节点。
    let mut head = restored_head(Vec::new());
    let mut stack: Vec<i32> = Vec::new();

    for line in lines {
        if line.is_empty() {
            continue;
        }
        // 元数据行：首个空格前为标签。坐标着法行形如 `1|h2e2|...`，不含空格。
        if let Some((tag, rest)) = line.split_once(' ') {
            if matches!(tag, "Event" | "Site" | "Date" | "Red" | "Black" | "FEN") {
                let value = unescape(rest);
                match tag {
                    "Event" => cm.name = Some(value),
                    "Site" => cm.city = Some(value),
                    "Date" => cm.date = Some(value),
                    "Red" => cm.red = Some(value),
                    "Black" => cm.black = Some(value),
                    "FEN" => cm.fen = rest.to_string(),
                    _ => unreachable!(),
                }
                continue;
            }
        }

        let fields = split_fields(line);
        if fields.len() < 4 {
            return Err("bad_txq".into());
        }
        let depth: usize = fields[0].parse().map_err(|_| "bad_txq".to_string())?;
        let mv = (!fields[1].is_empty()).then(|| fields[1].clone());
        let cn = (!fields[2].is_empty()).then(|| fields[2].clone());
        let remark = (!fields[3].is_empty()).then(|| fields[3].clone());
        if depth == 0 {
            // 根占位：保留根备注（写给本程序读回）。
            head.remark = remark;
            continue;
        }
        let rec = ManualRecord {
            id: depth as i32,
            score: None,
            mv,
            cn,
            remark,
            next: 0,
            children: Vec::new(),
        };

        // 根占位先入栈，之后按层级挂到父节点。
        while stack.len() > depth - 1 {
            stack.pop();
        }
        let parent_id = stack.last().copied();
        stack.push(rec.id);
        match parent_id {
            None => head.children.push(rec),
            Some(p) => find_mut(&mut head, p).expect("parent").children.push(rec),
        }
    }
    cm.head = head;
    Ok(cm)
}

/// 在树中按节点 id 查找可变引用（线性 DFS，棋谱规模小）。
fn find_mut<'a>(root: &'a mut ManualRecord, id: i32) -> Option<&'a mut ManualRecord> {
    if root.id == id {
        return Some(root);
    }
    for child in &mut root.children {
        if let Some(found) = find_mut(child, id) {
            return Some(found);
        }
    }
    None
}

/// 保存 TXQ 存档到文件（UTF-8 文本）。
pub fn save_txq(cm: &ChessManual, path: &Path) -> Result<(), String> {
    std::fs::write(path, txq_text(cm)).map_err(|e| e.to_string())
}

/// 读取本程序写出的 TXQ 文本存档。
pub fn read_txq(path: &Path) -> Result<ChessManual, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    parse_txq_text(&text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::build_linear;

    const FEN: &str =
        "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

    #[test]
    fn txq_roundtrips_metadata_and_line() {
        let cm = build_linear(FEN, &["h2e2".to_string(), "h9g7".to_string()]).unwrap();
        let mut tagged = cm.clone();
        tagged.name = Some("测试".into());
        tagged.city = Some("北京".into());
        tagged.red = Some("甲".into());
        let text = txq_text(&tagged);
        let back = parse_txq_text(&text).unwrap();
        assert_eq!(back.name, tagged.name);
        assert_eq!(back.city, tagged.city);
        assert_eq!(back.red, tagged.red);
        assert_eq!(back.fen, FEN);
        assert_eq!(back.head.children[0].mv.as_deref(), Some("h2e2"));
        assert_eq!(
            back.head.children[0].children[0].mv.as_deref(),
            Some("h9g7")
        );
    }

    #[test]
    fn txq_escapes_pipe_and_newline() {
        let mut cm = ChessManual::new(FEN);
        cm.head.remark = Some("中炮|屏风\n马".into());
        let text = txq_text(&cm);
        let back = parse_txq_text(&text).unwrap();
        assert_eq!(back.head.remark.as_deref(), Some("中炮|屏风\n马"));
    }
}
