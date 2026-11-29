//! UCI / UCCI 协议行解析。

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Protocol {
    Uci,
    Ucci,
}

impl Protocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Protocol::Uci => "uci",
            Protocol::Ucci => "ucci",
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Info {
    pub depth: Option<u32>,
    pub seldepth: Option<u32>,
    pub multipv: Option<u32>,
    pub score_cp: Option<i32>,
    pub score_mate: Option<i32>,
    pub nodes: Option<u64>,
    pub nps: Option<u64>,
    pub hashfull: Option<u32>,
    pub time_ms: Option<u64>,
    pub pv: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct BestMove {
    pub mv: Option<String>,
    pub ponder: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EngineOption {
    pub name: String,
    pub value: String,
}

pub fn valid_move(mv: &str) -> bool {
    let b = mv.as_bytes();
    b.len() == 4
        && b[0].is_ascii_lowercase()
        && (b'a'..=b'i').contains(&b[0])
        && b[1].is_ascii_digit()
        && (b'a'..=b'i').contains(&b[2])
        && b[3].is_ascii_digit()
}

/// 解析 `info ...` 行。UCI 的 `score cp N`、`score mate N` 与 UCCI 的 `score N` 都支持。
pub fn parse_info(line: &str) -> Option<Info> {
    let mut it = line.split_whitespace();
    if it.next()? != "info" {
        return None;
    }
    let tokens: Vec<&str> = it.collect();
    if tokens.first() == Some(&"string") {
        return None;
    }
    let mut info = Info::default();
    let mut i = 0;
    while i < tokens.len() {
        match tokens[i] {
            "depth" => {
                info.depth = tokens.get(i + 1).and_then(|t| t.parse().ok());
                i += 2;
            }
            "seldepth" => {
                info.seldepth = tokens.get(i + 1).and_then(|t| t.parse().ok());
                i += 2;
            }
            "multipv" => {
                info.multipv = tokens.get(i + 1).and_then(|t| t.parse().ok());
                i += 2;
            }
            "nodes" => {
                info.nodes = tokens.get(i + 1).and_then(|t| t.parse().ok());
                i += 2;
            }
            "nps" => {
                info.nps = tokens.get(i + 1).and_then(|t| t.parse().ok());
                i += 2;
            }
            "hashfull" => {
                info.hashfull = tokens.get(i + 1).and_then(|t| t.parse().ok());
                i += 2;
            }
            "time" => {
                info.time_ms = tokens.get(i + 1).and_then(|t| t.parse().ok());
                i += 2;
            }
            "score" => match tokens.get(i + 1).copied() {
                Some("cp") => {
                    info.score_cp = tokens.get(i + 2).and_then(|t| t.parse().ok());
                    i += 3;
                }
                Some("mate") => {
                    info.score_mate = tokens.get(i + 2).and_then(|t| t.parse().ok());
                    i += 3;
                }
                Some(v) => {
                    info.score_cp = v.parse().ok();
                    i += 2;
                }
                None => i += 1,
            },
            "pv" => {
                info.pv = tokens[i + 1..].iter().map(|s| s.to_string()).collect();
                break;
            }
            _ => i += 1,
        }
    }
    if info == Info::default() {
        None
    } else {
        Some(info)
    }
}

pub fn parse_bestmove(line: &str) -> Option<BestMove> {
    let tokens: Vec<&str> = line.split_whitespace().collect();
    if tokens.first().copied() != Some("bestmove") {
        return None;
    }
    let mut bm = BestMove::default();
    if let Some(mv) = tokens.get(1) {
        if valid_move(mv) {
            bm.mv = Some(mv.to_string());
        }
    }
    if let Some(pos) = tokens.iter().position(|t| *t == "ponder") {
        if let Some(p) = tokens.get(pos + 1) {
            if valid_move(p) {
                bm.ponder = Some(p.to_string());
            }
        }
    }
    Some(bm)
}

/// 解析 `option name X type T default V [min a max b]` 行。
pub fn parse_option(line: &str) -> Option<EngineOption> {
    let rest = line.trim().strip_prefix("option ")?;
    let type_idx = rest.find(" type ")?;
    let name = rest[..type_idx].strip_prefix("name ")?.trim();
    if name.is_empty() {
        return None;
    }
    let tail = &rest[type_idx + " type ".len()..];
    let default_idx = tail.find(" default ")?;
    let mut value = &tail[default_idx + " default ".len()..];
    for kw in [" min ", " max "] {
        if let Some(idx) = value.find(kw) {
            value = &value[..idx];
        }
    }
    Some(EngineOption {
        name: name.to_string(),
        value: value.trim().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_pikafish_info() {
        let info = parse_info(
            "info depth 12 seldepth 17 multipv 1 score cp 35 nodes 123456 nps 450000 hashfull 120 time 274 pv h2e2 h9g7 h0g2",
        )
        .unwrap();
        assert_eq!(info.depth, Some(12));
        assert_eq!(info.seldepth, Some(17));
        assert_eq!(info.multipv, Some(1));
        assert_eq!(info.score_cp, Some(35));
        assert_eq!(info.score_mate, None);
        assert_eq!(info.nodes, Some(123456));
        assert_eq!(info.nps, Some(450000));
        assert_eq!(info.hashfull, Some(120));
        assert_eq!(info.time_ms, Some(274));
        assert_eq!(info.pv, vec!["h2e2", "h9g7", "h0g2"]);
    }

    #[test]
    fn parses_ucci_plain_score() {
        let info = parse_info("info depth 8 score -42 pv c3c4 h9g7").unwrap();
        assert_eq!(info.depth, Some(8));
        assert_eq!(info.score_cp, Some(-42));
        assert_eq!(info.pv, vec!["c3c4", "h9g7"]);
    }

    #[test]
    fn parses_mate_score() {
        let info = parse_info("info depth 20 score mate 3 pv h2e2").unwrap();
        assert_eq!(info.score_mate, Some(3));
        assert_eq!(info.score_cp, None);
    }

    #[test]
    fn ignores_info_string() {
        assert_eq!(parse_info("info string NNUE evaluation enabled"), None);
        assert_eq!(parse_info("info"), None);
    }

    #[test]
    fn parses_bestmove() {
        let bm = parse_bestmove("bestmove h2e2 ponder h9g7").unwrap();
        assert_eq!(bm.mv.as_deref(), Some("h2e2"));
        assert_eq!(bm.ponder.as_deref(), Some("h9g7"));

        let bm = parse_bestmove("bestmove b2b6").unwrap();
        assert_eq!(bm.mv.as_deref(), Some("b2b6"));
        assert_eq!(bm.ponder, None);
    }

    #[test]
    fn bestmove_none_and_invalid() {
        assert_eq!(parse_bestmove("bestmove (none)").unwrap().mv, None);
        assert_eq!(parse_bestmove("bestmove none").unwrap().mv, None);
        assert_eq!(parse_bestmove("bestmove z9z9").unwrap().mv, None);
        assert_eq!(parse_bestmove("info depth 1"), None);
    }

    #[test]
    fn parses_options() {
        let o = parse_option("option name Threads type spin default 1 min 1 max 1024").unwrap();
        assert_eq!(o.name, "Threads");
        assert_eq!(o.value, "1");

        let o = parse_option("option name Skill Level type spin default 20 min 0 max 20").unwrap();
        assert_eq!(o.name, "Skill Level");
        assert_eq!(o.value, "20");

        let o = parse_option("option name EvalFile type string default pikafish.nnue").unwrap();
        assert_eq!(o.name, "EvalFile");
        assert_eq!(o.value, "pikafish.nnue");

        let o = parse_option("option name MultiPV type spin default 1 min 1 max 500").unwrap();
        assert_eq!(o.name, "MultiPV");
        assert_eq!(o.value, "1");

        assert_eq!(parse_option("option name Clear Hash type button"), None);
        assert_eq!(parse_option("id name Pikafish"), None);
    }
}
