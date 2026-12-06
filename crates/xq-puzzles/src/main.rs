//! 题库数据生成器。
//!
//! 做两件事：
//! 1. 从随机对局里反复采样局面，用「连将 + 防守方唯一应着」的穷举搜索确认
//!    进攻方存在**唯一解**的 N 步杀（N = 1..3）；
//! 2. 把确认过的杀局写成前端直接消费的 JSON（`web/src/data/puzzles.json`）。
//!
//! 之所以自己生成而不是抄现成题库：每一条解着都由 xq-core 的规则内核跑过一遍，
//! 与 App 内 `play_move` 用的是同一套判定，不会出现“答案在棋盘上走不通”的情况。
//!
//! 用法：
//! ```text
//! cargo run -p xq-puzzles --bin gen-puzzles -- [--games 500] [--seed 7] [--out ../../web/src/data/puzzles.json]
//! ```
//! 复现同一份数据：固定 `--seed` 与 `--games` 即可。

use std::collections::BTreeMap;
use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use xq_core::{
    apply_move, board_to_fen, can_go, fen_to_board, is_jiang, is_red, step_for_engine, tactic_list,
    Grid, MoveOutcome, Point, Step, INIT_FEN,
};

/// 一条边：着法、走完后的棋盘、走法结果
type Node = (Step, Grid, MoveOutcome);

#[derive(Serialize)]
struct PuzzleFile {
    /// 数据集说明，前端与后续维护者看这一行就够
    note: &'static str,
    /// 生成日期（UTC）
    generated: String,
    /// 生成参数，方便复现
    seed: u64,
    games: u32,
    puzzles: Vec<Puzzle>,
}

#[derive(Serialize)]
struct Puzzle {
    id: String,
    fen: String,
    /// 轮到谁走："red" / "black"
    side: &'static str,
    /// 进攻方需要走几步将死
    mate: u8,
    /// UCCI 着法：进攻方、防守方交替，最后一步为绝杀
    moves: Vec<String>,
    /// 杀法标签（可多个）
    tags: Vec<String>,
    /// 双方合计子力数
    pieces: u32,
}

// ---------------- 随机数 ----------------

struct Rng(u64);

impl Rng {
    fn new(seed: u64) -> Self {
        Self(seed.max(1))
    }

    fn next_u32(&mut self) -> u32 {
        // xorshift64*
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        (x >> 32) as u32
    }

    fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            self.next_u32() as usize % n
        }
    }
}

// ---------------- 规则搜索 ----------------

/// 一方的全部合法着法（已经滤掉送将与不合规则的着法）。
fn legal_moves(grid: &Grid, red: bool) -> Vec<Node> {
    tactic_list(grid, red)
        .into_iter()
        .filter_map(|step| {
            let mut next = *grid;
            let outcome = apply_move(&mut next, step)?;
            Some((step, next, outcome))
        })
        .collect()
}

/// 进攻方视角的强制杀搜索：进攻方只走将军，防守方必须只有唯一应着。
/// `n` 是进攻方还剩几步。
fn win(grid: &Grid, atk_red: bool, side_is_atk: bool, n: u8) -> Option<Vec<Step>> {
    if side_is_atk {
        if n == 0 {
            return None;
        }
        for (step, next, outcome) in legal_moves(grid, atk_red) {
            if !outcome.check {
                continue;
            }
            if outcome.mate {
                if n == 1 {
                    return Some(vec![step]);
                }
                continue;
            }
            if n == 1 {
                continue;
            }
            if let Some(mut rest) = win(&next, atk_red, false, n - 1) {
                rest.insert(0, step);
                return Some(rest);
            }
        }
        None
    } else {
        let mut replies = legal_moves(grid, !atk_red);
        if replies.len() != 1 {
            // 防守方有多个应着（或无子可走）：这一路不是唯一的题解
            return None;
        }
        let (reply, next, _) = replies.remove(0);
        let mut rest = win(&next, atk_red, true, n)?;
        rest.insert(0, reply);
        Some(rest)
    }
}

/// 找出「恰好 n 步、首着唯一」的杀局；有更短解法时返回 None（归到更简单的档）。
fn unique_line(grid: &Grid, atk_red: bool, n: u8) -> Option<Vec<Step>> {
    if n > 1 && win(grid, atk_red, true, n - 1).is_some() {
        return None;
    }
    let mut count = 0u8;
    let mut found: Option<Vec<Step>> = None;
    for (step, next, outcome) in legal_moves(grid, atk_red) {
        if !outcome.check {
            continue;
        }
        let line = if outcome.mate {
            (n == 1).then(|| vec![step])
        } else if n == 1 {
            None
        } else {
            win(&next, atk_red, false, n - 1).map(|mut rest| {
                rest.insert(0, step);
                rest
            })
        };
        if let Some(line) = line {
            count += 1;
            if count > 1 {
                return None;
            }
            found = Some(line);
        }
    }
    found
}

/// 目标格是否被 `from` 上的棋子攻击（与 App 的威胁提示同一套判定）。
fn attacks(grid: &Grid, from: Point, to: Point) -> bool {
    let attacker = grid[from.y as usize][from.x as usize];
    if attacker == ' ' {
        return false;
    }
    let mut probe = *grid;
    probe[to.y as usize][to.x as usize] = if is_red(attacker) { 'k' } else { 'K' };
    can_go(&probe, from, to)
}

fn count_pieces(grid: &Grid) -> u32 {
    grid.iter()
        .flat_map(|row| row.iter())
        .filter(|&&c| c != ' ')
        .count() as u32
}

fn find_king(grid: &Grid, red: bool) -> Option<Point> {
    for y in 0..10 {
        for x in 0..9 {
            let c = grid[y][x];
            if (c == 'K') == red && (c == 'K' || c == 'k') {
                return Some(Point::new(x as i32, y as i32));
            }
        }
    }
    None
}

/// 双帅是否照面（白脸将成立时，终局两帅之间没有子）。
fn kings_face(grid: &Grid) -> bool {
    let (Some(rk), Some(bk)) = (find_king(grid, true), find_king(grid, false)) else {
        return false;
    };
    if rk.x != bk.x {
        return false;
    }
    let (y1, y2) = if rk.y < bk.y { (rk.y, bk.y) } else { (bk.y, rk.y) };
    ((y1 + 1)..y2).all(|y| grid[y as usize][rk.x as usize] == ' ')
}

/// 杀法标签：全部由终局/末着的可计算特征得出，不做主观判断。
fn mate_tags(before: &Grid, after: &Grid, last: Step, atk_red: bool) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    let mover = before[last.start.y as usize][last.start.x as usize];

    // 双将：终局时防守方将/帅同时被两枚以上棋子攻击
    if let Some(king) = find_king(after, !atk_red) {
        let mut attackers = 0;
        for y in 0..10 {
            for x in 0..9 {
                let c = after[y][x];
                if c != ' ' && is_red(c) == atk_red && attacks(after, Point::new(x as i32, y as i32), king)
                {
                    attackers += 1;
                }
            }
        }
        if attackers >= 2 {
            tags.push("双将".into());
        }
    }

    // 白脸将：终局双帅照面
    if kings_face(after) {
        tags.push("白脸将".into());
    }

    let count = |ch: char| {
        after
            .iter()
            .flat_map(|row| row.iter())
            .filter(|&&c| c == ch)
            .count()
    };
    let (r, n, c, p, k) = if atk_red {
        ('R', 'N', 'C', 'P', 'K')
    } else {
        ('r', 'n', 'c', 'p', 'k')
    };

    match mover {
        'r' | 'R' => {
            if count(r) >= 2 {
                tags.push("双车".into());
            } else {
                tags.push("单车".into());
            }
        }
        'c' | 'C' => {
            if count(c) >= 2 {
                tags.push("重炮".into());
                if count(n) >= 1 {
                    tags.push("马后炮".into());
                }
            } else if count(n) >= 1 {
                tags.push("马后炮".into());
            } else {
                tags.push("炮杀".into());
            }
        }
        'n' | 'N' => {
            // 挂角马：马跳到九宫角（仕角）将军
            let corner = (last.end.x == 3 || last.end.x == 5)
                && (last.end.y == 0 || last.end.y == 9);
            tags.push(if corner { "挂角马".into() } else { "马杀".into() });
        }
        'p' | 'P' => tags.push("兵杀".into()),
        'k' | 'K' => tags.push("帅杀".into()),
        _ => {}
    }

    // 去掉重复（例如重炮 + 马后炮 同时成立是两类特征，保留；纯重复才去）
    let mut seen = HashSet::new();
    tags.retain(|tag| seen.insert(tag.clone()));
    let _ = (k, p); // 保留元组变量便于阅读兵种
    tags
}

// ---------------- 对局采样 ----------------

/// 从标准开局随机走一局，返回每一步之后的局面（含行棋方）。
fn playout(rng: &mut Rng, max_plies: u32) -> Vec<(Grid, bool)> {
    let mut grid = fen_to_board(INIT_FEN).expect("init fen");
    let mut red = true;
    let mut history = vec![(grid, red)];

    for _ in 0..max_plies {
        let moves = legal_moves(&grid, red);
        if moves.is_empty() {
            break;
        }
        // 偏向吃子/将军：让对局更快进入有杀机的残局，也保留一定随机性
        let mut pick = moves[rng.below(moves.len())].clone();
        let mut best = score_of(&pick.2);
        for _ in 0..3 {
            let cand = &moves[rng.below(moves.len())];
            let s = score_of(&cand.2);
            if s > best || (s == best && rng.below(2) == 0) {
                best = s;
                pick = cand.clone();
            }
        }
        let (_, next, outcome) = pick;
        grid = next;
        red = !red;
        history.push((grid, red));
        if outcome.mate {
            break;
        }
    }
    history
}

fn score_of(outcome: &MoveOutcome) -> u32 {
    (outcome.captured != ' ') as u32 * 2 + outcome.check as u32
}

fn main() {
    let mut games = 500u32;
    let mut seed = 7u64;
    let mut out = PathBuf::from("../../web/src/data/puzzles.json");
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--games" => games = args.next().and_then(|v| v.parse().ok()).unwrap_or(games),
            "--seed" => seed = args.next().and_then(|v| v.parse().ok()).unwrap_or(seed),
            "--out" => {
                out = PathBuf::from(args.next().unwrap_or_else(|| out.display().to_string()))
            }
            _ => {}
        }
    }

    let mut rng = Rng::new(seed);
    let mut candidates: Vec<(Puzzle, u32)> = Vec::new();
    let mut seen_fen: HashSet<String> = HashSet::new();
    let mut tried = 0u32;

    for _ in 0..games {
        let history = playout(&mut rng, 180);
        if history.len() < 8 {
            continue;
        }
        // 只在终局前的十几个回合里找：那里通常就是杀棋的形成过程
        let start = history.len().saturating_sub(14);
        for (grid, side) in &history[start..history.len().saturating_sub(1)] {
            tried += 1;
            // 题面必须是“轮到自己走、且自己没被将”的局面
            if is_jiang(grid, *side) {
                continue;
            }
            if count_pieces(grid) > 26 {
                continue;
            }
            for n in 1..=3u8 {
                if let Some(line) = unique_line(grid, *side, n) {
                    let fen = board_to_fen(grid, Some(*side));
                    let key = fen.split(' ').next().unwrap_or("").to_string();
                    if !seen_fen.insert(key) {
                        break;
                    }
                    // 末着的棋盘与起点棋盘，供标签分析
                    let mut replay = *grid;
                    let mut last_step = line[0];
                    for step in &line {
                        last_step = *step;
                        apply_move(&mut replay, *step);
                    }
                    let mut before_last = *grid;
                    for step in &line[..line.len() - 1] {
                        apply_move(&mut before_last, *step);
                    }
                    let tags = mate_tags(&before_last, &replay, last_step, *side);
                    let puzzle = Puzzle {
                        id: String::new(),
                        fen,
                        side: if *side { "red" } else { "black" },
                        mate: n,
                        moves: line.iter().map(|s| step_for_engine(*s)).collect(),
                        tags,
                        pieces: count_pieces(grid),
                    };
                    candidates.push((puzzle, strategy_rank(&history, &grid)));
                    break;
                }
            }
        }
    }

    // 选材：每档按“局面干净程度”排一下，保证难度分布与主题覆盖
    let mut by_mate: BTreeMap<u8, Vec<(Puzzle, u32)>> = BTreeMap::new();
    for (puzzle, rank) in candidates {
        by_mate.entry(puzzle.mate).or_default().push((puzzle, rank));
    }
    let mut chosen: Vec<Puzzle> = Vec::new();
    for (mate, mut list) in by_mate {
        list.sort_by(|a, b| b.1.cmp(&a.1));
        let quota = match mate {
            1 => 12,
            2 => 34,
            _ => 24,
        };
        // 主题均衡：每轮从剩余里挑“带尚未满额标签”的题，尽量把各种杀法都收进来
        let mut tag_count: BTreeMap<String, u32> = BTreeMap::new();
        let mut picked: Vec<Puzzle> = Vec::new();
        while picked.len() < quota && !list.is_empty() {
            let mut best_idx = 0;
            let mut best_score = i64::MIN;
            for (i, (puzzle, _)) in list.iter().enumerate() {
                let novelty: i64 = puzzle
                    .tags
                    .iter()
                    .map(|tag| 6 - tag_count.get(tag).copied().unwrap_or(0) as i64)
                    .sum();
                if novelty > best_score {
                    best_score = novelty;
                    best_idx = i;
                }
            }
            let (puzzle, _) = list.remove(best_idx);
            for tag in &puzzle.tags {
                *tag_count.entry(tag.clone()).or_insert(0) += 1;
            }
            picked.push(puzzle);
        }
        chosen.extend(picked);
    }

    // 编号：按难度从易到难，同档内按子力数从少到多
    chosen.sort_by_key(|p| (p.mate, p.pieces));
    for (i, puzzle) in chosen.iter_mut().enumerate() {
        puzzle.id = format!("p{:03}", i + 1);
    }

    let file = PuzzleFile {
        note: "由 xq-core 穷举校验生成的杀法题库：首着唯一、每位防守方应着唯一、末着为绝杀。",
        generated: chrono_like_now(),
        seed,
        games,
        puzzles: chosen,
    };

    let json = serde_json::to_string_pretty(&file).expect("serialize");
    if let Some(parent) = out.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(&out, json).expect("write json");

    println!(
        "采样局面 {} 个，候选杀局 {} 条，最终收录 {} 条 → {}",
        tried,
        file.puzzles.len(),
        file.puzzles.len(),
        out.display()
    );
    for mate in 1..=3u8 {
        let count = file.puzzles.iter().filter(|p| p.mate == mate).count();
        println!("  {} 步杀：{} 条", mate, count);
    }
    let mut tags: BTreeMap<&str, u32> = BTreeMap::new();
    for p in &file.puzzles {
        for tag in &p.tags {
            *tags.entry(tag.as_str()).or_insert(0) += 1;
        }
    }
    println!("  标签分布：{:?}", tags);
}

/// 采样排序分：越靠近终局、子力越少的局面越像“纯杀法题”
fn strategy_rank(history: &[(Grid, bool)], grid: &Grid) -> u32 {
    let idx = history
        .iter()
        .position(|(g, _)| g == grid)
        .unwrap_or(history.len());
    1000u32.saturating_sub((history.len() - idx) as u32 * 4)
        + (30u32.saturating_sub(count_pieces(grid)))
}

/// 不引入时间库：用 UNIX 时间戳换算成 UTC 日期，够用且无额外依赖
fn chrono_like_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    // 1970-01-01 + days（简化版公历算法）
    let (y, m, d) = civil_from_days(days);
    format!("{:04}-{:02}-{:02}", y, m, d)
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}
