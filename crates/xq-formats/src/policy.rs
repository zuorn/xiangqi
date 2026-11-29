//! 选招排序，对应 Java `OpenBook.sort`。
//!
//! BEST_SCORE / BEST_WINRATE 与 Java 稳定排序逐项一致。随机规则在 Java 里
//! 使用不满足比较器契约的随机 comparator，结果本身不可复现；这里实现为
//! 等价意图：FULL_RANDOM 整体洗牌，POSITIVE_RANDOM 只在正分条目内部洗牌、
//! 其余按分数降序。

use std::time::{SystemTime, UNIX_EPOCH};

use crate::BookEntry;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MoveRule {
    #[default]
    BestScore,
    BestWinrate,
    PositiveRandom,
    FullRandom,
}

impl MoveRule {
    pub fn as_str(self) -> &'static str {
        match self {
            MoveRule::BestScore => "BEST_SCORE",
            MoveRule::BestWinrate => "BEST_WINRATE",
            MoveRule::PositiveRandom => "POSITIVE_RANDOM",
            MoveRule::FullRandom => "FULL_RANDOM",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "BEST_SCORE" => MoveRule::BestScore,
            "BEST_WINRATE" => MoveRule::BestWinrate,
            "POSITIVE_RANDOM" => MoveRule::PositiveRandom,
            "FULL_RANDOM" => MoveRule::FullRandom,
            _ => return None,
        })
    }
}

pub(crate) fn sort(list: &mut [BookEntry], rule: MoveRule) {
    match rule {
        MoveRule::BestScore => {
            list.sort_by(|a, b| b.score.cmp(&a.score));
        }
        MoveRule::BestWinrate => {
            list.sort_by(|a, b| b.win_rate.total_cmp(&a.win_rate));
        }
        MoveRule::FullRandom => shuffle(list),
        MoveRule::PositiveRandom => {
            list.sort_by(|a, b| b.score.cmp(&a.score));
            let positive = list.iter().take_while(|e| e.score > 0).count();
            shuffle(&mut list[..positive]);
        }
    }
}

fn shuffle(list: &mut [BookEntry]) {
    let mut state = seed();
    for i in (1..list.len()).rev() {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let j = ((state >> 33) as usize) % (i + 1);
        list.swap(i, j);
    }
}

fn seed() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0x9E37_79B9_7F4A_7C15)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(score: i32, win_rate: f64) -> BookEntry {
        BookEntry {
            score,
            win_rate,
            ..Default::default()
        }
    }

    #[test]
    fn best_score_is_descending_and_stable() {
        let mut list = vec![entry(10, 1.0), entry(30, 2.0), entry(10, 3.0)];
        sort(&mut list, MoveRule::BestScore);
        assert_eq!(list.iter().map(|e| e.score).collect::<Vec<_>>(), [30, 10, 10]);
        assert_eq!(list[1].win_rate, 1.0);
        assert_eq!(list[2].win_rate, 3.0);
    }

    #[test]
    fn best_winrate_orders_by_winrate() {
        let mut list = vec![entry(99, 1.0), entry(1, 55.5), entry(50, 2.0)];
        sort(&mut list, MoveRule::BestWinrate);
        assert_eq!(
            list.iter().map(|e| e.score).collect::<Vec<_>>(),
            [1, 50, 99]
        );
    }

    #[test]
    fn positive_random_keeps_non_positive_after_positive() {
        let mut list = vec![entry(-5, 0.0), entry(7, 0.0), entry(0, 0.0), entry(9, 0.0)];
        sort(&mut list, MoveRule::PositiveRandom);
        let first_two: Vec<_> = list[..2].iter().map(|e| e.score).collect();
        assert!(first_two.contains(&7) && first_two.contains(&9));
        assert_eq!(list[2].score, 0);
        assert_eq!(list[3].score, -5);
    }
}
