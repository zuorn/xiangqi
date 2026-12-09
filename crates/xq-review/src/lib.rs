//! 棋谱复盘评级：胜率换算、损失分档、准确率与附加标记判定。
//!
//! 口径与皮卡鱼象棋在线（xiangqiai.com）一致：
//! - 分数按 Elo 400 模型换算成胜率，并夹在 [2.45, 97.55]，避免 0/100 让损失失去意义；
//! - 损失以「胜率百分点」为单位，分档边界 0.5 / 2 / 5 / 10 / 20；
//! - 单步准确率沿用 lichess 公式（103.1668、0.04354 两个常数）；
//! - 整盘准确率是「波动加权平均」与「调和平均」的均值。

use serde::{Deserialize, Serialize};

/// 分档阈值（单位：胜率百分点）。边界归属与线上站点一致：
/// `<= 0.5` 最佳、`<= 2` 优秀、`< 5` 好着、`< 10` 软着、`< 20` 错着、其余漏着。
pub const BEST: f64 = 0.5;
pub const EXCELLENT: f64 = 2.0;
pub const GOOD: f64 = 5.0;
pub const INACCURACY: f64 = 10.0;
pub const MISTAKE: f64 = 20.0;

/// 一套可调的档位边界，由设置页传入；顺序必须递增，见 [`Limits::sanitized`]。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    pub best: f64,
    pub excellent: f64,
    pub good: f64,
    pub inaccuracy: f64,
    pub mistake: f64,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            best: BEST,
            excellent: EXCELLENT,
            good: GOOD,
            inaccuracy: INACCURACY,
            mistake: MISTAKE,
        }
    }
}

impl Limits {
    /// 挡住前端的畸形值：非有限 / 非正整体回退默认，再把顺序拉成单调递增。
    pub fn sanitized(self) -> Self {
        let values = [
            self.best,
            self.excellent,
            self.good,
            self.inaccuracy,
            self.mistake,
        ];
        if values.iter().any(|v| !v.is_finite() || *v <= 0.0) {
            return Limits::default();
        }
        Limits {
            best: self.best,
            excellent: self.excellent.max(self.best),
            good: self.good.max(self.excellent.max(self.best)),
            inaccuracy: self.inaccuracy.max(self.good.max(self.excellent).max(self.best)),
            mistake: self
                .mistake
                .max(self.inaccuracy.max(self.good).max(self.excellent).max(self.best)),
        }
    }
}

/// 胜率上界：`100 / (1 + 10^(-640/400))`，对应 +640 分的局面。
pub const WIN_MAX: f64 = 97.549_698_2;
pub const WIN_MIN: f64 = 100.0 - WIN_MAX;

/// 引擎评分（行棋方视角）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Score {
    Cp(i32),
    Mate(i32),
}

impl Score {
    pub fn from_parts(cp: Option<i32>, mate: Option<i32>) -> Option<Self> {
        match (mate, cp) {
            (Some(m), _) => Some(Score::Mate(m)),
            (None, Some(c)) => Some(Score::Cp(c)),
            _ => None,
        }
    }
}

/// 未夹取的胜率：mate 直接给 100 / 0。
pub fn win_percent_raw(score: Score) -> f64 {
    match score {
        Score::Mate(m) if m > 0 => 100.0,
        Score::Mate(_) => 0.0,
        Score::Cp(cp) => 100.0 / (1.0 + 10f64.powf(-(cp as f64) / 400.0)),
    }
}

/// 夹取后的胜率，用于计算损失。
pub fn win_percent(score: Score) -> f64 {
    win_percent_raw(score).clamp(WIN_MIN, WIN_MAX)
}

/// 把「子局面（对方视角）」的胜率翻回本方视角。
pub fn flip(win: f64) -> f64 {
    100.0 - win
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Class {
    Best,
    Excellent,
    Good,
    Inaccuracy,
    Mistake,
    Blunder,
    MissedWin,
}

impl Class {
    /// 是否算「问题着法」：软着及以上，或者错失良机。
    pub fn is_problem(self) -> bool {
        matches!(
            self,
            Class::Inaccuracy | Class::Mistake | Class::Blunder | Class::MissedWin
        )
    }

    pub fn symbol(self) -> &'static str {
        match self {
            Class::Best => "★",
            Class::Excellent => "👍",
            Class::Good => "✓",
            Class::Inaccuracy => "?!",
            Class::Mistake => "?",
            Class::Blunder => "??",
            Class::MissedWin => "×",
        }
    }
}

/// 按胜率损失分档。
///
/// `before` / `after` 都是本方视角的夹取胜率；`after_raw` 是未夹取的 after（丢杀时用它换算对方胜率）。
/// `is_best` 表示这步就是引擎首选；`mate_lost` 表示把本方必杀走丢了。
pub fn classify(before: f64, after: f64, after_raw: f64, is_best: bool, mate_lost: bool) -> Class {
    classify_with(
        Limits::default(),
        before,
        after,
        after_raw,
        is_best,
        mate_lost,
    )
}

/// 同 [`classify`]，档位边界由调用方给（设置页的灵敏度档）。
pub fn classify_with(
    limits: Limits,
    before: f64,
    after: f64,
    after_raw: f64,
    is_best: bool,
    mate_lost: bool,
) -> Class {
    let limits = limits.sanitized();
    if mate_lost {
        // 丢杀后改用「对方胜率」分档：对方仍几乎无望（<= excellent）只算优秀，>= mistake 才算错失良机。
        let opponent = 100.0 - after_raw;
        return if opponent <= limits.excellent {
            Class::Excellent
        } else if opponent < limits.good {
            Class::Good
        } else if opponent < limits.inaccuracy {
            Class::Inaccuracy
        } else if opponent < limits.mistake {
            Class::Mistake
        } else {
            Class::MissedWin
        };
    }
    let loss = before - after;
    if is_best || loss <= limits.best {
        Class::Best
    } else if loss <= limits.excellent {
        Class::Excellent
    } else if loss < limits.good {
        Class::Good
    } else if loss < limits.inaccuracy {
        Class::Inaccuracy
    } else if loss < limits.mistake {
        Class::Mistake
    } else {
        Class::Blunder
    }
}

/// 附加标记：只在满足条件时出现，不改变基础分档。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Badge {
    /// 妙手：不易发现的好棋，常常是弃子
    Brilliant,
    /// 绝佳：唯一能守住局面的一步
    Great,
    /// 谱着：ECCO 认得出的开局着法
    Book,
    /// 错失良机：没抓住对方的失误
    Miss,
    /// 慢：能杀，但有更快的杀法
    Slow,
}

/// 单步准确率（lichess 口径）。`loss` 为胜率百分点。
pub fn accuracy(before: f64, after: f64) -> f64 {
    if after >= before {
        return 100.0;
    }
    let loss = before - after;
    let raw = 103.166_810_071_164_9 * (-0.043_544_153_867_539_51 * loss).exp()
        - 3.166_924_740_191_411;
    (raw + 1.0).clamp(0.0, 100.0)
}

/// 局部波动：窗口内准确率的标准差，夹在 0.5–12，用作加权平均的权重。
pub fn volatility(values: &[f64]) -> Vec<f64> {
    let n = values.len();
    if n == 0 {
        return Vec::new();
    }
    let window = ((n.saturating_sub(1)) / 10).clamp(2, 8);
    (0..n)
        .map(|i| {
            let start = i.saturating_sub(window);
            let end = (i + window + 1).min(n);
            let slice = &values[start..end];
            let mean = slice.iter().sum::<f64>() / slice.len() as f64;
            let var = slice
                .iter()
                .map(|v| (v - mean).powi(2))
                .sum::<f64>()
                / slice.len() as f64;
            var.sqrt().clamp(0.5, 12.0)
        })
        .collect()
}

/// 整盘准确率：加权平均与调和平均再取均值。
pub fn overall_accuracy(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let weights = volatility(values);
    let weight_sum: f64 = weights.iter().sum();
    let weighted: f64 = if weight_sum > 0.0 {
        values
            .iter()
            .zip(&weights)
            .map(|(v, w)| v * w)
            .sum::<f64>()
            / weight_sum
    } else {
        values.iter().sum::<f64>() / values.len() as f64
    };
    let harmonic = 1.0
        / (values
            .iter()
            .map(|v| 1.0 / v.max(1e-9))
            .sum::<f64>()
            / values.len() as f64);
    ((weighted + harmonic) / 2.0).clamp(0.0, 100.0)
}

/// 妙手判定：与最佳差 ≤ 1.5 点、走后仍守住 ≥ 45、且有弃子证据。
pub fn is_brilliant(best_gap: f64, after_win: f64, sacrifice: bool) -> bool {
    best_gap <= 1.5 && after_win >= 45.0 && sacrifice
}

/// 绝佳判定：就是引擎首选，且首选比次选高 ≥ 15 点（唯一能守住），合法着法数 ≥ 2。
pub fn is_great(is_best: bool, best_win: f64, second_win: Option<f64>, legal_moves: usize) -> bool {
    let Some(second) = second_win else {
        return false;
    };
    is_best && legal_moves >= 2 && (best_win - second) >= 15.0
}

/// 慢杀判定：走前 mate in t（1..=15），走后仍要 r >= t+1 步才杀。
pub fn is_slow(mate_before: Option<i32>, mate_after: Option<i32>) -> bool {
    let (Some(t), Some(m)) = (mate_before, mate_after) else {
        return false;
    };
    if !(1..=15).contains(&t) || m >= 0 {
        return false;
    }
    let r = -m;
    r >= t + 1
}

/// 丢杀判定：走前是 mate in t>0，走后不再是将死对方。
pub fn mate_lost(mate_before: Option<i32>, mate_after: Option<i32>, best: bool) -> bool {
    let Some(t) = mate_before else {
        return false;
    };
    if t <= 0 {
        return false;
    }
    // 子局面是对方视角：mate < 0 表示对方被将死，杀还在。
    // mate == 0 是引擎对「无着可走局面」的专用输出（`info depth 0 score mate 0`），
    // 也是「对方已被将死」，同样说明杀还在，不能算丢杀。
    if mate_after.is_some_and(|m| m <= 0) {
        return false;
    }
    !best
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-6
    }

    #[test]
    fn win_percent_matches_elo_model() {
        assert!(close(win_percent(Score::Cp(0)), 50.0));
        assert!(close(win_percent(Score::Cp(400)), 90.909_090_9));
        assert!(close(win_percent(Score::Cp(-400)), 9.090_909_1));
        assert!(close(win_percent(Score::Mate(3)), WIN_MAX));
        assert!(close(win_percent(Score::Mate(-3)), WIN_MIN));
        // 高分被夹住，避免 100% 造成假损失
        assert!(close(win_percent(Score::Cp(2000)), WIN_MAX));
    }

    #[test]
    fn classify_boundaries() {
        // 正好 0.5 仍算最佳
        assert_eq!(classify(50.0, 49.5, 49.5, false, false), Class::Best);
        // 正好 2.0 算优秀，2.1 掉进好着
        assert_eq!(classify(50.0, 48.0, 48.0, false, false), Class::Excellent);
        assert_eq!(classify(50.0, 47.9, 47.9, false, false), Class::Good);
        // 正好 5.0 算软着（严格小于 5 才是好着）
        assert_eq!(classify(50.0, 45.0, 45.0, false, false), Class::Inaccuracy);
        assert_eq!(classify(50.0, 40.0, 40.0, false, false), Class::Mistake);
        assert_eq!(classify(50.0, 30.0, 30.0, false, false), Class::Blunder);
    }

    #[test]
    fn best_flag_wins_over_loss() {
        // 引擎首选但换算后有微小损失，仍标最佳
        assert_eq!(classify(50.0, 47.0, 47.0, true, false), Class::Best);
    }

    #[test]
    fn mate_lost_branch_uses_opponent_win() {
        // 丢杀后对方只剩 1% 机会：只算优秀
        assert_eq!(classify(100.0, 97.55, 99.0, false, true), Class::Excellent);
        // 丢杀后对方有 25% 机会：错失良机
        assert_eq!(classify(100.0, 60.0, 75.0, false, true), Class::MissedWin);
    }

    #[test]
    fn accuracy_curve() {
        assert!(close(accuracy(50.0, 50.0), 100.0));
        assert!(close(accuracy(50.0, 60.0), 100.0));
        let a = accuracy(50.0, 40.0);
        assert!(a > 60.0 && a < 70.0, "10 点损失应落在 60–70，实际 {a}");
        // 掉 50 点仍有约 9.5 的准确率，掉满 100 点才归零
        assert!(accuracy(50.0, 0.0) > 0.0);
        assert_eq!(accuracy(50.0, -50.0), 0.0);
    }

    #[test]
    fn overall_accuracy_in_range() {
        let values = [100.0, 96.0, 88.0, 72.0, 100.0, 91.0];
        let acc = overall_accuracy(&values);
        assert!(acc > 80.0 && acc <= 100.0, "实际 {acc}");
        assert_eq!(overall_accuracy(&[]), 0.0);
    }

    #[test]
    fn customs_limits_shift_bands() {
        let strict = Limits {
            best: 0.3,
            excellent: 1.2,
            good: 3.5,
            inaccuracy: 7.0,
            mistake: 14.0,
        };
        let loose = Limits {
            best: 0.8,
            excellent: 3.0,
            good: 7.0,
            inaccuracy: 14.0,
            mistake: 25.0,
        };
        // 1.5 点损失：标准算优秀（<=2），严格掉到好着（>1.2）
        assert_eq!(classify(50.0, 48.5, 48.5, false, false), Class::Excellent);
        assert_eq!(
            classify_with(strict, 50.0, 48.5, 48.5, false, false),
            Class::Good
        );
        // 6 点损失：标准算软着（>=5），宽松仍算好着（<7）
        assert_eq!(classify(50.0, 44.0, 44.0, false, false), Class::Inaccuracy);
        assert_eq!(classify_with(loose, 50.0, 44.0, 44.0, false, false), Class::Good);
    }

    #[test]
    fn limits_are_sanitized() {
        // 0 或负数视为畸形，整体回退默认
        let bad = Limits {
            best: 0.0,
            excellent: 2.0,
            good: 5.0,
            inaccuracy: 10.0,
            mistake: 20.0,
        };
        assert_eq!(bad.sanitized(), Limits::default());
        // 乱序会被拉成递增，不会出现「漏着门槛低于错着」
        let unordered = Limits {
            best: 5.0,
            excellent: 2.0,
            good: 3.0,
            inaccuracy: 2.0,
            mistake: 1.0,
        };
        let fixed = unordered.sanitized();
        assert!(fixed.best <= fixed.excellent);
        assert!(fixed.excellent <= fixed.good);
        assert!(fixed.good <= fixed.inaccuracy);
        assert!(fixed.inaccuracy <= fixed.mistake);
    }

    #[test]
    fn sanctions() {
        assert!(is_brilliant(1.0, 50.0, true));
        assert!(!is_brilliant(2.0, 50.0, true));
        assert!(!is_brilliant(1.0, 40.0, true));
        assert!(!is_brilliant(1.0, 50.0, false));

        assert!(is_great(true, 60.0, Some(44.0), 30));
        assert!(!is_great(true, 60.0, Some(46.0), 30));
        assert!(!is_great(false, 60.0, Some(40.0), 30));

        assert!(is_slow(Some(3), Some(-5)));
        assert!(!is_slow(Some(3), Some(-3)));
        assert!(!is_slow(None, Some(-5)));

        assert!(mate_lost(Some(3), None, false));
        assert!(!mate_lost(Some(3), None, true));
        assert!(!mate_lost(Some(3), Some(-2), false));
        assert!(!mate_lost(None, Some(4), false));
        // mate 0 = 引擎对「已被将死局面」的专用输出，也要算杀还在
        assert!(!mate_lost(Some(2), Some(0), false));
        // 走前已被将死（mate 0）不是丢杀
        assert!(!mate_lost(Some(0), Some(0), false));
    }
}
