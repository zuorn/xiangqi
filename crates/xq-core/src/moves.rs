//! 走法判定、将军/绝杀与局面演化，语义与 Java 版 `XiangqiUtils` / `ChessBoard` 一致。

use serde::{Deserialize, Serialize};

use crate::board::{in_bounds, is_red, Grid, Point, Step, EMPTY};

/// 着法结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoveOutcome {
    /// 被吃掉的棋子（空格表示无子）。
    pub captured: char,
    /// 走完后是否将军。
    pub check: bool,
    /// 走完后是否绝杀（对方无解将着法）。
    pub mate: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum MoveError {
    /// 不符合走法规则。
    Illegal,
    /// 会导致己方被将军。
    SelfCheck,
}

/// 判断一步走法是否符合规则，对应 `XiangqiUtils.canGo`。
pub fn can_go(grid: &Grid, from: Point, to: Point) -> bool {
    if !in_bounds(from) || !in_bounds(to) {
        return false;
    }
    let (r1, c1) = (from.y as usize, from.x as usize);
    let (r2, c2) = (to.y as usize, to.x as usize);
    let piece = grid[r1][c1];
    if piece == EMPTY || (grid[r2][c2] != EMPTY && is_red(piece) == is_red(grid[r2][c2])) {
        return false;
    }
    let dr = (r1 as i32 - r2 as i32).abs();
    let dc = (c1 as i32 - c2 as i32).abs();
    match piece {
        'r' | 'R' => {
            if r1 != r2 && c1 != c2 {
                return false;
            }
            if r1 == r2 {
                let (start, end) = if c1 > c2 { (c2, c1) } else { (c1, c2) };
                ((start + 1)..end).all(|c| grid[r1][c] == EMPTY)
            } else {
                let (start, end) = if r1 > r2 { (r2, r1) } else { (r1, r2) };
                ((start + 1)..end).all(|r| grid[r][c1] == EMPTY)
            }
        }
        'n' | 'N' => {
            if !((dr == 1 && dc == 2) || (dr == 2 && dc == 1)) {
                return false;
            }
            let leg = if dr == 2 {
                if r2 > r1 {
                    grid[r1 + 1][c1]
                } else {
                    grid[r1 - 1][c1]
                }
            } else if c2 > c1 {
                grid[r1][c1 + 1]
            } else {
                grid[r1][c1 - 1]
            };
            leg == EMPTY
        }
        'b' | 'B' => {
            let red = is_red(piece);
            if (red && r2 < 5) || (!red && r2 > 4) {
                return false;
            }
            if dr != 2 || dc != 2 {
                return false;
            }
            grid[(r1 + r2) / 2][(c1 + c2) / 2] == EMPTY
        }
        'a' | 'A' => {
            if c2 < 3 || c2 > 5 {
                return false;
            }
            let red = is_red(piece);
            if (red && r2 < 7) || (!red && r2 > 2) {
                return false;
            }
            dr == 1 && dc == 1
        }
        'k' | 'K' => {
            if c2 < 3 || c2 > 5 {
                return false;
            }
            let red = is_red(piece);
            if (red && r2 < 7) || (!red && r2 > 2) {
                return false;
            }
            (dr == 1 && dc == 0) || (dr == 0 && dc == 1)
        }
        'c' | 'C' => {
            if r1 != r2 && c1 != c2 {
                return false;
            }
            let screens = if r1 == r2 {
                let (start, end) = if c1 > c2 { (c2, c1) } else { (c1, c2) };
                ((start + 1)..end)
                    .filter(|&c| grid[r1][c] != EMPTY)
                    .count()
            } else {
                let (start, end) = if r1 > r2 { (r2, r1) } else { (r1, r2) };
                ((start + 1)..end)
                    .filter(|&r| grid[r][c1] != EMPTY)
                    .count()
            };
            (screens == 1 && grid[r2][c2] != EMPTY) || (screens == 0 && grid[r2][c2] == EMPTY)
        }
        'p' => {
            if r1 < 5 {
                c1 == c2 && r2 == r1 + 1
            } else {
                (c1 == c2 && r2 == r1 + 1) || (r1 == r2 && dc == 1)
            }
        }
        'P' => {
            if r1 >= 5 {
                c1 == c2 && r2 + 1 == r1
            } else {
                (c1 == c2 && r2 + 1 == r1) || (r1 == r2 && dc == 1)
            }
        }
        _ => false,
    }
}

/// 指定一方是否被将军，对应 `XiangqiUtils.isJiang`。
pub fn is_jiang(grid: &Grid, is_red: bool) -> bool {
    let mut bx = 0i32;
    let mut by = 0i32;
    'black: for i in 0..3 {
        for j in 3..6 {
            if grid[i][j] == 'k' {
                bx = j as i32;
                by = i as i32;
                break 'black;
            }
        }
    }
    let mut rx = 0i32;
    let mut ry = 0i32;
    'red: for i in 7..10 {
        for j in 3..6 {
            if grid[i][j] == 'K' {
                rx = j as i32;
                ry = i as i32;
                break 'red;
            }
        }
    }

    let (x, y) = if is_red { (rx, ry) } else { (bx, by) };
    if x == 0 && y == 0 {
        return false;
    }
    let at = |yy: i32, xx: i32| grid[yy as usize][xx as usize];
    let enemy_rook = |c: char| if is_red { c == 'r' } else { c == 'R' };
    let enemy_cannon = |c: char| if is_red { c == 'c' } else { c == 'C' };

    // 左
    let mut search_pao = false;
    let mut i = x - 1;
    while i >= 0 {
        if !search_pao {
            if i == x - 1 && ((is_red && at(y, i) == 'p') || (!is_red && at(y, i) == 'P')) {
                return true;
            }
            if enemy_rook(at(y, i)) {
                return true;
            }
            if at(y, i) != EMPTY {
                search_pao = true;
            }
        } else {
            if enemy_cannon(at(y, i)) {
                return true;
            }
            if at(y, i) != EMPTY {
                break;
            }
        }
        i -= 1;
    }
    // 右
    search_pao = false;
    i = x + 1;
    while i < 9 {
        if !search_pao {
            if i == x + 1 && ((is_red && at(y, i) == 'p') || (!is_red && at(y, i) == 'P')) {
                return true;
            }
            if enemy_rook(at(y, i)) {
                return true;
            }
            if at(y, i) != EMPTY {
                search_pao = true;
            }
        } else {
            if enemy_cannon(at(y, i)) {
                return true;
            }
            if at(y, i) != EMPTY {
                break;
            }
        }
        i += 1;
    }
    // 上
    search_pao = false;
    let mut j = y - 1;
    while j >= 0 {
        if !search_pao {
            if j == y - 1 && is_red && at(j, x) == 'p' {
                return true;
            }
            if enemy_rook(at(j, x)) {
                return true;
            }
            if at(j, x) != EMPTY {
                search_pao = true;
            }
        } else {
            if enemy_cannon(at(j, x)) {
                return true;
            }
            if at(j, x) != EMPTY {
                break;
            }
        }
        j -= 1;
    }
    // 下
    search_pao = false;
    j = y + 1;
    while j < 10 {
        if !search_pao {
            if j == y + 1 && !is_red && at(j, x) == 'P' {
                return true;
            }
            if enemy_rook(at(j, x)) {
                return true;
            }
            if at(j, x) != EMPTY {
                search_pao = true;
            }
        } else {
            if enemy_cannon(at(j, x)) {
                return true;
            }
            if at(j, x) != EMPTY {
                break;
            }
        }
        j += 1;
    }

    // 马
    if y - 2 >= 0
        && ((is_red
            && ((at(y - 2, x + 1) == 'n' && at(y - 1, x + 1) == EMPTY)
                || (at(y - 2, x - 1) == 'n' && at(y - 1, x - 1) == EMPTY)))
            || (!is_red
                && ((at(y - 2, x + 1) == 'N' && at(y - 1, x + 1) == EMPTY)
                    || (at(y - 2, x - 1) == 'N' && at(y - 1, x - 1) == EMPTY))))
    {
        return true;
    }
    if y + 2 < 10
        && ((is_red
            && ((at(y + 2, x + 1) == 'n' && at(y + 1, x + 1) == EMPTY)
                || (at(y + 2, x - 1) == 'n' && at(y + 1, x - 1) == EMPTY)))
            || (!is_red
                && ((at(y + 2, x + 1) == 'N' && at(y + 1, x + 1) == EMPTY)
                    || (at(y + 2, x - 1) == 'N' && at(y + 1, x - 1) == EMPTY))))
    {
        return true;
    }
    if y - 1 >= 0
        && ((is_red
            && ((at(y - 1, x - 2) == 'n' && at(y - 1, x - 1) == EMPTY)
                || (at(y - 1, x + 2) == 'n' && at(y - 1, x + 1) == EMPTY)))
            || (!is_red
                && ((at(y - 1, x - 2) == 'N' && at(y - 1, x - 1) == EMPTY)
                    || (at(y - 1, x + 2) == 'N' && at(y - 1, x + 1) == EMPTY))))
    {
        return true;
    }
    if y + 1 < 10
        && ((is_red
            && ((at(y + 1, x - 2) == 'n' && at(y + 1, x - 1) == EMPTY)
                || (at(y + 1, x + 2) == 'n' && at(y + 1, x + 1) == EMPTY)))
            || (!is_red
                && ((at(y + 1, x - 2) == 'N' && at(y + 1, x - 1) == EMPTY)
                    || (at(y + 1, x + 2) == 'N' && at(y + 1, x + 1) == EMPTY))))
    {
        return true;
    }

    // 将帅照面
    if rx == bx {
        let mut all_empty = true;
        let mut k = by + 1;
        while k < ry {
            if at(k, rx) != EMPTY {
                all_empty = false;
                break;
            }
            k += 1;
        }
        if all_empty {
            return true;
        }
    }

    false
}

/// 指定一方是否无解将着法（被绝杀），对应 `XiangqiUtils.isSha`。
pub fn is_sha(grid: &Grid, is_red: bool) -> bool {
    let mut work = *grid;
    for i in 0..10 {
        for j in 0..9 {
            let c = work[i][j];
            if c != EMPTY && crate::board::is_red(c) == is_red && jie_jiang(&mut work, is_red, j as i32, i as i32) {
                return false;
            }
        }
    }
    true
}

fn jie_jiang_move(grid: &mut Grid, is_red: bool, x1: i32, y1: i32, x2: i32, y2: i32) -> bool {
    let (r1, c1, r2, c2) = (y1 as usize, x1 as usize, y2 as usize, x2 as usize);
    let captured = grid[r2][c2];
    grid[r2][c2] = grid[r1][c1];
    grid[r1][c1] = EMPTY;
    let in_check = is_jiang(grid, is_red);
    grid[r1][c1] = grid[r2][c2];
    grid[r2][c2] = captured;
    !in_check
}

/// 尝试某子全部伪合法着法，存在一步能解将则返回 true（对应 `jieJiang(board, isRed, x, y)`）。
fn jie_jiang(grid: &mut Grid, is_red: bool, x: i32, y: i32) -> bool {
    let at = |g: &Grid, yy: i32, xx: i32| g[yy as usize][xx as usize];
    let enemy_or_empty = |g: &Grid, yy: i32, xx: i32| {
        let c = at(g, yy, xx);
        c == EMPTY || crate::board::is_red(c) != is_red
    };
    match grid[y as usize][x as usize] {
        'k' | 'K' => {
            if x - 1 >= 3
                && enemy_or_empty(grid, y, x - 1)
                && jie_jiang_move(grid, is_red, x, y, x - 1, y)
            {
                return true;
            }
            if x + 1 <= 5
                && enemy_or_empty(grid, y, x + 1)
                && jie_jiang_move(grid, is_red, x, y, x + 1, y)
            {
                return true;
            }
            if ((is_red && y - 1 >= 7) || (!is_red && y - 1 >= 0))
                && enemy_or_empty(grid, y - 1, x)
                && jie_jiang_move(grid, is_red, x, y, x, y - 1)
            {
                return true;
            }
            if ((is_red && y + 1 <= 9) || (!is_red && y + 1 <= 2))
                && enemy_or_empty(grid, y + 1, x)
                && jie_jiang_move(grid, is_red, x, y, x, y + 1)
            {
                return true;
            }
            false
        }
        'c' | 'C' => {
            for (dx, dy) in [(-1i32, 0i32), (1, 0), (0, -1), (0, 1)] {
                let mut f = false;
                let mut xx = x + dx;
                let mut yy = y + dy;
                while (0..9).contains(&xx) && (0..10).contains(&yy) {
                    if !f {
                        if at(grid, yy, xx) == EMPTY {
                            if jie_jiang_move(grid, is_red, x, y, xx, yy) {
                                return true;
                            }
                        } else {
                            f = true;
                        }
                    } else if at(grid, yy, xx) != EMPTY {
                        if crate::board::is_red(at(grid, yy, xx)) != is_red
                            && jie_jiang_move(grid, is_red, x, y, xx, yy)
                        {
                            return true;
                        }
                        break;
                    }
                    xx += dx;
                    yy += dy;
                }
            }
            false
        }
        'p' | 'P' => {
            if (is_red && y - 1 >= 0) || (!is_red && y + 1 <= 9) {
                let yy = if is_red { y - 1 } else { y + 1 };
                if enemy_or_empty(grid, yy, x) && jie_jiang_move(grid, is_red, x, y, x, yy) {
                    return true;
                }
            }
            if ((is_red && y <= 4) || (!is_red && y >= 5)) && x - 1 >= 0 {
                if enemy_or_empty(grid, y, x - 1) && jie_jiang_move(grid, is_red, x, y, x - 1, y) {
                    return true;
                }
            }
            if ((is_red && y <= 4) || (!is_red && y >= 5)) && x + 1 <= 8 {
                if enemy_or_empty(grid, y, x + 1) && jie_jiang_move(grid, is_red, x, y, x + 1, y) {
                    return true;
                }
            }
            false
        }
        'r' | 'R' => {
            for (dx, dy) in [(-1i32, 0i32), (1, 0), (0, -1), (0, 1)] {
                let mut xx = x + dx;
                let mut yy = y + dy;
                while (0..9).contains(&xx) && (0..10).contains(&yy) {
                    if enemy_or_empty(grid, yy, xx) {
                        if jie_jiang_move(grid, is_red, x, y, xx, yy) {
                            return true;
                        }
                    } else {
                        break;
                    }
                    xx += dx;
                    yy += dy;
                }
            }
            false
        }
        'n' | 'N' => {
            let try_to = |g: &mut Grid, tx: i32, ty: i32| -> bool {
                if !(0..9).contains(&tx) || !(0..10).contains(&ty) {
                    return false;
                }
                enemy_or_empty(g, ty, tx) && jie_jiang_move(g, is_red, x, y, tx, ty)
            };
            if x - 2 >= 0 && at(grid, y, x - 1) == EMPTY {
                if try_to(grid, x - 2, y - 1) || try_to(grid, x - 2, y + 1) {
                    return true;
                }
            }
            if x + 2 <= 8 && at(grid, y, x + 1) == EMPTY {
                if try_to(grid, x + 2, y - 1) || try_to(grid, x + 2, y + 1) {
                    return true;
                }
            }
            if y - 2 >= 0 && at(grid, y - 1, x) == EMPTY {
                if try_to(grid, x - 1, y - 2) || try_to(grid, x + 1, y - 2) {
                    return true;
                }
            }
            if y + 2 <= 9 && at(grid, y + 1, x) == EMPTY {
                if try_to(grid, x - 1, y + 2) || try_to(grid, x + 1, y + 2) {
                    return true;
                }
            }
            false
        }
        'b' | 'B' => {
            let jump = |g: &mut Grid, tx: i32, ty: i32, ex: i32, ey: i32| -> bool {
                if at(g, ey, ex) != EMPTY {
                    return false;
                }
                enemy_or_empty(g, ty, tx) && jie_jiang_move(g, is_red, x, y, tx, ty)
            };
            if x - 2 >= 0 && y - 2 >= 0 && ((is_red && y - 2 >= 5) || !is_red) {
                if jump(grid, x - 2, y - 2, x - 1, y - 1) {
                    return true;
                }
            }
            if x - 2 >= 0 && y + 2 <= 9 && ((!is_red && y + 2 <= 4) || is_red) {
                if jump(grid, x - 2, y + 2, x - 1, y + 1) {
                    return true;
                }
            }
            if x + 2 <= 8 && y - 2 >= 0 && ((is_red && y - 2 >= 5) || !is_red) {
                if jump(grid, x + 2, y - 2, x + 1, y - 1) {
                    return true;
                }
            }
            if x + 2 <= 8 && y + 2 <= 9 && ((!is_red && y + 2 <= 4) || is_red) {
                if jump(grid, x + 2, y + 2, x + 1, y + 1) {
                    return true;
                }
            }
            false
        }
        'a' | 'A' => {
            let y_min = if is_red { 7 } else { 0 };
            let y_max = if is_red { 9 } else { 2 };
            if x - 1 >= 3 && y - 1 >= y_min && enemy_or_empty(grid, y - 1, x - 1)
                && jie_jiang_move(grid, is_red, x, y, x - 1, y - 1)
            {
                return true;
            }
            if x - 1 >= 3 && y + 1 <= y_max && enemy_or_empty(grid, y + 1, x - 1)
                && jie_jiang_move(grid, is_red, x, y, x - 1, y + 1)
            {
                return true;
            }
            if x + 1 <= 5 && y - 1 >= y_min && enemy_or_empty(grid, y - 1, x + 1)
                && jie_jiang_move(grid, is_red, x, y, x + 1, y - 1)
            {
                return true;
            }
            if x + 1 <= 5 && y + 1 <= y_max && enemy_or_empty(grid, y + 1, x + 1)
                && jie_jiang_move(grid, is_red, x, y, x + 1, y + 1)
            {
                return true;
            }
            false
        }
        _ => false,
    }
}

/// 执行着法：不校验走法规则，但会拒绝送将（回退），对应 `ChessBoard.move` 的纯逻辑。
pub fn apply_move(grid: &mut Grid, step: Step) -> Option<MoveOutcome> {
    let from = step.start;
    let to = step.end;
    if !in_bounds(from) || !in_bounds(to) {
        return None;
    }
    let (r1, c1) = (from.y as usize, from.x as usize);
    let (r2, c2) = (to.y as usize, to.x as usize);
    let piece = grid[r1][c1];
    if piece == EMPTY {
        return None;
    }
    let mover_is_red = is_red(piece);
    let captured = grid[r2][c2];
    grid[r2][c2] = piece;
    grid[r1][c1] = EMPTY;
    if is_jiang(grid, mover_is_red) {
        grid[r1][c1] = piece;
        grid[r2][c2] = captured;
        return None;
    }
    Some(MoveOutcome {
        captured,
        check: is_jiang(grid, !mover_is_red),
        mate: is_sha(grid, !mover_is_red),
    })
}

/// UI 入口：先按规则校验，再执行，返回新棋盘与结果。
pub fn try_move(grid: &Grid, from: Point, to: Point) -> Result<(Grid, MoveOutcome), MoveError> {
    if !can_go(grid, from, to) {
        return Err(MoveError::Illegal);
    }
    let mut next = *grid;
    match apply_move(&mut next, Step::new(from, to)) {
        Some(outcome) => Ok((next, outcome)),
        None => Err(MoveError::SelfCheck),
    }
}

/// 枚举出某一方所有被敌方攻击到的棋子坐标（威胁提示用）。
///
/// 语义：把棋盘临时视为“轮到行棋方的对手走子”，遍历敌方每一枚棋子的伪合法着法，
/// 所有落点上的己方棋子即被威胁。将帅照面这类隔空将军也由 `can_go` 覆盖不到的
/// 情况在调用方按需补充；这里只做普通子力攻击判定。
pub fn threatened_pieces(grid: &Grid, red_go: bool) -> Vec<Point> {
    let mut list = Vec::new();
    // 轮到 red_go 一方时，敌方棋子负责攻击。
    let enemy_red = !red_go;
    let mut seen = [[false; 9]; 10];
    for i in 0..10 {
        for j in 0..9 {
            let c = grid[i][j];
            if c == EMPTY || is_red(c) != enemy_red {
                continue;
            }
            let from = Point::new(j as i32, i as i32);
            for i2 in 0..10 {
                for j2 in 0..9 {
                    let to = Point::new(j2 as i32, i2 as i32);
                    if (i != i2 || j != j2) && can_go(grid, from, to) {
                        let target = grid[i2][j2];
                        if target != EMPTY && is_red(target) != enemy_red && !seen[i2][j2] {
                            seen[i2][j2] = true;
                            list.push(to);
                        }
                    }
                }
            }
        }
    }
    list
}

/// 目标格是否被 `from` 上的棋子攻击：把目标格换成异色靶子，
/// 让 `can_go` 走“吃子”的判定路径（车炮要通路/炮架，马要别腿，象士将受区域限制）。
fn attacks_square(grid: &Grid, from: Point, to: Point) -> bool {
    let attacker = grid[from.y as usize][from.x as usize];
    if attacker == EMPTY {
        return false;
    }
    let mut probe = *grid;
    probe[to.y as usize][to.x as usize] = if is_red(attacker) { 'k' } else { 'K' };
    can_go(&probe, from, to)
}

/// 受威胁且无保护的己方棋子：正被敌方攻击，但己方没有任何棋子能攻击回该格。
/// 有子保护的受攻棋子不算——吃过去会被吃回来，不构成实际损失。
pub fn hanging_pieces(grid: &Grid, red_go: bool) -> Vec<Point> {
    let mut attacked = [[false; 9]; 10];
    let mut defended = [[false; 9]; 10];
    for i in 0..10 {
        for j in 0..9 {
            let c = grid[i][j];
            if c == EMPTY {
                continue;
            }
            let from = Point::new(j as i32, i as i32);
            let own = is_red(c) == red_go;
            for i2 in 0..10 {
                for j2 in 0..9 {
                    if i == i2 && j == j2 {
                        continue;
                    }
                    if !attacks_square(grid, from, Point::new(j2 as i32, i2 as i32)) {
                        continue;
                    }
                    if own {
                        defended[i2][j2] = true;
                    } else {
                        attacked[i2][j2] = true;
                    }
                }
            }
        }
    }
    let mut list = Vec::new();
    for i in 0..10 {
        for j in 0..9 {
            let c = grid[i][j];
            if c != EMPTY && is_red(c) == red_go && attacked[i][j] && !defended[i][j] {
                list.push(Point::new(j as i32, i as i32));
            }
        }
    }
    list
}

/// 枚举一方所有符合走法规则的着法（不筛除送将），对应 `ChessBoard.getTacticList`。
pub fn tactic_list(grid: &Grid, red_go: bool) -> Vec<Step> {
    let mut list = Vec::new();
    for i in 0..10 {
        for j in 0..9 {
            let c = grid[i][j];
            if c != EMPTY && is_red(c) == red_go {
                let from = Point::new(j as i32, i as i32);
                for i2 in 0..10 {
                    for j2 in 0..9 {
                        let to = Point::new(j2 as i32, i2 as i32);
                        if (i != i2 || j != j2) && can_go(grid, from, to) {
                            list.push(Step::new(from, to));
                        }
                    }
                }
            }
        }
    }
    list
}

/// 引擎着法格式，对应 `ChessBoard.stepForEngine`。
pub fn step_for_engine(step: Step) -> String {
    format!(
        "{}{}{}{}",
        (b'a' + step.start.x as u8) as char,
        9 - step.start.y,
        (b'a' + step.end.x as u8) as char,
        9 - step.end.y
    )
}

/// 解析引擎着法，对应 `ChessBoard.stepForBoard`。
pub fn step_for_board(mv: &str) -> Option<Step> {
    let b = mv.as_bytes();
    if b.len() != 4 {
        return None;
    }
    let col = |c: u8| {
        if (b'a'..=b'i').contains(&c) {
            Some((c - b'a') as i32)
        } else {
            None
        }
    };
    let row = |c: u8| {
        if (b'0'..=b'9').contains(&c) {
            Some(9 - (c - b'0') as i32)
        } else {
            None
        }
    };
    Some(Step::new(
        Point::new(col(b[0])?, row(b[1])?),
        Point::new(col(b[2])?, row(b[3])?),
    ))
}

/// 子力相对价值（车 9、马 4、炮 4.5、象士 2、兵 1、过河兵 2、将 0），
/// 与网页版皮卡鱼「落点会被吃」提示的净子力口径一致。
fn piece_value(piece: char, y: i32) -> f32 {
    match piece.to_ascii_lowercase() {
        'r' => 9.0,
        'n' => 4.0,
        'c' => 4.5,
        'b' | 'a' => 2.0,
        'p' => {
            // 红兵过河到 row<=4、黑卒过河到 row>=5，价值翻倍。
            let crossed = if is_red(piece) { y <= 4 } else { y >= 5 };
            if crossed {
                2.0
            } else {
                1.0
            }
        }
        _ => 0.0,
    }
}

/// 一个合法落点及其危险等级：`0` 安全、`1` 会被吃但不亏（交换或对方亏子）、`2` 会亏子。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoveHint {
    pub x: i32,
    pub y: i32,
    /// 目标格上被吃的棋子；空表示落在空格。
    pub captured: Option<char>,
    pub danger: u8,
}

/// 某一方的合法落点：走法规则成立，且不送将（含将帅照面）。
pub fn legal_targets(grid: &Grid, from: Point) -> Vec<Point> {
    let mut list = Vec::new();
    if !in_bounds(from) {
        return list;
    }
    if grid[from.y as usize][from.x as usize] == EMPTY {
        return list;
    }
    for y in 0..10 {
        for x in 0..9 {
            let to = Point::new(x, y);
            if to == from {
                continue;
            }
            if can_go(grid, from, to) && try_move(grid, from, to).is_ok() {
                list.push(to);
            }
        }
    }
    list
}

/// 走完这一步后，目标格是否会被对方反吃（用于把"有根子"的损失折价）。
fn can_recapture(grid: &Grid, to: Point) -> bool {
    let target = grid[to.y as usize][to.x as usize];
    if target == EMPTY {
        return false;
    }
    let red = is_red(target);
    for y in 0..10 {
        for x in 0..9 {
            let c = grid[y][x];
            if c == EMPTY || is_red(c) == red {
                continue;
            }
            let from = Point::new(x as i32, y as i32);
            if can_go(grid, from, to) && try_move(grid, from, to).is_ok() {
                return true;
            }
        }
    }
    false
}

/// 走到某一格之后，对方能在这格上取得的净子力收益：
/// 没有攻击者 → `0`；吃到的子抵得上损失 → `1`；净亏子 → `2`。
pub fn move_danger(grid: &Grid, from: Point, to: Point) -> u8 {
    if !in_bounds(from) || !in_bounds(to) {
        return 0;
    }
    let piece = grid[from.y as usize][from.x as usize];
    if piece == EMPTY || piece.to_ascii_lowercase() == 'k' {
        return 0;
    }
    let next = match try_move(grid, from, to) {
        Ok((g, _)) => g,
        Err(_) => return 0,
    };
    let captured = grid[to.y as usize][to.x as usize];
    let gain = if captured == EMPTY {
        0.0
    } else {
        piece_value(captured, to.y)
    };
    // 移动子按目标格计价值：兵过河后立刻按 2 分算。
    let own = piece_value(piece, to.y);
    let enemy_red = !is_red(piece);
    let mut worst: Option<f32> = None;
    for y in 0..10 {
        for x in 0..9 {
            let c = next[y][x];
            if c == EMPTY || is_red(c) != enemy_red {
                continue;
            }
            let attacker = Point::new(x as i32, y as i32);
            if !can_go(&next, attacker, to) {
                continue;
            }
            // 攻击者吃掉这颗子后能否被我方吃回：能吃回就只亏"兑子差额"。
            let mut after = next;
            after[to.y as usize][to.x as usize] = c;
            after[y][x] = EMPTY;
            let loss = if can_recapture(&after, to) {
                own - piece_value(c, attacker.y)
            } else {
                own
            };
            worst = Some(worst.map_or(loss, |w| w.max(loss)));
        }
    }
    match worst {
        None => 0,
        Some(w) if gain - w >= -0.5 => 1,
        Some(_) => 2,
    }
}

/// UI 入口：枚举某个棋子的全部落点，并给每个落点标出危险等级。
pub fn move_hints(grid: &Grid, from: Point) -> Vec<MoveHint> {
    legal_targets(grid, from)
        .into_iter()
        .map(|to| {
            let captured = grid[to.y as usize][to.x as usize];
            MoveHint {
                x: to.x,
                y: to.y,
                captured: (captured != EMPTY).then_some(captured),
                danger: move_danger(grid, from, to),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::{fen_to_board, init_board};

    fn board(fen: &str) -> Grid {
        fen_to_board(fen).expect("valid test fen")
    }

    fn p(x: i32, y: i32) -> Point {
        Point::new(x, y)
    }

    #[test]
    fn rook_moves_require_clear_path() {
        let g = init_board();
        assert!(can_go(&g, p(0, 9), p(0, 8)));
        assert!(can_go(&g, p(0, 9), p(0, 7)));
        assert!(!can_go(&g, p(0, 9), p(0, 6))); // 己方兵挡路
        assert!(!can_go(&g, p(0, 9), p(0, 5))); // 越过己方兵
        assert!(!can_go(&g, p(0, 9), p(1, 9))); // 己方马挡路
        assert!(!can_go(&g, p(0, 9), p(1, 8)));
    }

    #[test]
    fn horse_leg_blocks_move() {
        let mut g = init_board();
        assert!(can_go(&g, p(1, 9), p(2, 7)));
        g[8][1] = 'P'; // 蹩马腿
        assert!(!can_go(&g, p(1, 9), p(2, 7)));
    }

    #[test]
    fn elephant_cannot_cross_river() {
        let g = board("4k4/9/9/9/9/9/4B4/9/9/4K4 w - - 0 1");
        assert!(can_go(&g, p(4, 6), p(2, 8)));
        assert!(!can_go(&g, p(4, 6), p(2, 4)));
    }

    #[test]
    fn advisor_and_king_stay_in_palace() {
        let g = init_board();
        assert!(can_go(&g, p(3, 9), p(4, 8)));
        assert!(!can_go(&g, p(3, 9), p(2, 8)));
        assert!(can_go(&g, p(4, 9), p(4, 8)));
        assert!(!can_go(&g, p(4, 9), p(3, 8)));
    }

    #[test]
    fn cannon_needs_exactly_one_screen_to_capture() {
        let g = init_board();
        assert!(can_go(&g, p(1, 7), p(1, 3)));
        assert!(!can_go(&g, p(1, 7), p(1, 2))); // 无炮架不能吃
        assert!(!can_go(&g, p(1, 7), p(1, 1))); // 无炮架不能吃
        assert!(can_go(&g, p(1, 7), p(1, 0))); // 黑炮作架吃马
    }

    #[test]
    fn pawn_rules_before_and_after_river() {
        let g = init_board();
        assert!(can_go(&g, p(0, 6), p(0, 5)));
        assert!(!can_go(&g, p(0, 6), p(1, 6)));

        let crossed = board("4k4/9/9/9/9/2p6/9/9/9/4K4 w - - 0 1");
        assert!(can_go(&crossed, p(2, 5), p(3, 5)));
        assert!(can_go(&crossed, p(2, 5), p(2, 6)));
        assert!(!can_go(&crossed, p(2, 5), p(2, 4)));

        let red_crossed = board("4k4/9/9/9/2P6/9/9/9/9/4K4 w - - 0 1");
        assert!(can_go(&red_crossed, p(2, 4), p(3, 4)));
        assert!(!can_go(&red_crossed, p(2, 4), p(2, 5)));
    }

    #[test]
    fn no_check_at_start_position() {
        let g = init_board();
        assert!(!is_jiang(&g, true));
        assert!(!is_jiang(&g, false));
        assert!(!is_sha(&g, true));
        assert!(!is_sha(&g, false));
    }

    #[test]
    fn flying_general_checks_both_sides() {
        let g = board("4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1");
        assert!(is_jiang(&g, true));
        assert!(is_jiang(&g, false));
    }

    #[test]
    fn rook_cannon_horse_pawn_checks_are_detected() {
        let rook = board("4k4/9/9/9/9/9/9/9/4R4/4K4 w - - 0 1");
        assert!(is_jiang(&rook, false));
        assert!(!is_jiang(&rook, true));

        let cannon = board("4k4/9/9/9/4p4/9/9/4C4/9/4K4 w - - 0 1");
        assert!(is_jiang(&cannon, false));
        assert!(!is_jiang(&cannon, true));

        let horse = board("4k4/9/5N3/9/4P4/9/9/9/9/4K4 w - - 0 1");
        assert!(is_jiang(&horse, false));
        assert!(!is_jiang(&horse, true));

        let pawn = board("4k4/4P4/9/9/9/9/9/9/9/4K4 w - - 0 1");
        assert!(is_jiang(&pawn, false));
        assert!(!is_jiang(&pawn, true));
    }

    #[test]
    fn ladder_rooks_are_mate() {
        let g = board("R2k5/9/9/9/9/9/9/9/3R5/4K4 w - - 0 1");
        assert!(is_jiang(&g, false));
        assert!(is_sha(&g, false));
        assert!(!is_sha(&g, true));
    }

    #[test]
    fn hanging_pieces_excludes_defended_ones() {
        // 黑车在黑方底线，正对红车：红车被攻击且无人保护 → 悬子
        let hanging = board("4k4/9/3r5/9/9/3R5/9/9/9/4K4 w - - 0 1");
        assert_eq!(hanging_pieces(&hanging, true), vec![p(3, 5)]);

        // 红马（d4 一格的拐腿）能保护 d5 的红车 → 不再算悬子
        let defended = board("4k4/9/3r5/9/1N7/3R5/9/9/9/4K4 w - - 0 1");
        assert!(hanging_pieces(&defended, true).is_empty());
    }

    #[test]
    fn apply_move_rejects_exposing_own_king() {
        let mut g = board("4k4/9/9/9/9/9/9/4R4/9/4K4 w - - 0 1");
        let before = g;
        assert_eq!(apply_move(&mut g, Step::new(p(4, 7), p(3, 7))), None);
        assert_eq!(g, before);
    }

    #[test]
    fn apply_move_reports_capture_and_check() {
        let mut g = init_board();
        let outcome = apply_move(&mut g, step_for_board("h2e2").unwrap()).unwrap();
        assert_eq!(outcome.captured, ' ');
        assert!(!outcome.check);
        assert!(!outcome.mate);
        assert_eq!(g[7][7], ' ');
        assert_eq!(g[7][4], 'C');
    }

    #[test]
    fn try_move_validates_rules() {
        let g = init_board();
        assert_eq!(try_move(&g, p(0, 9), p(0, 6)), Err(MoveError::Illegal));
        let (next, _) = try_move(&g, p(0, 9), p(0, 7)).unwrap();
        assert_eq!(next[7][0], 'R');
    }

    #[test]
    fn tactic_list_matches_known_opening_moves() {
        let list = tactic_list(&init_board(), true);
        assert_eq!(list.len(), 44);
        let strings: Vec<String> = list.iter().map(|&s| step_for_engine(s)).collect();
        for mv in ["h2e2", "b2b6", "a3a4", "b0c2", "e0e1"] {
            assert!(strings.contains(&mv.to_string()), "missing {mv}");
        }
    }

    #[test]
    fn engine_step_roundtrip() {
        let step = step_for_board("h2e2").unwrap();
        assert_eq!(step, Step::new(p(7, 7), p(4, 7)));
        assert_eq!(step_for_engine(step), "h2e2");
        assert_eq!(step_for_board("k9k0"), None);
        assert_eq!(step_for_board("abc"), None);
    }

    #[test]
    fn move_hints_skip_self_check_and_own_occupied_targets() {
        // 红车挡在黑车与红帅之间：横走让出纵线就是送将，不该出现在落点里。
        let g = board("3rk4/9/9/9/9/9/9/9/3R5/3K5 w - - 0 1");
        let hints = move_hints(&g, p(3, 8));
        assert!(!hints.iter().any(|h| h.x == 2 && h.y == 8));
        assert!(hints.iter().any(|h| h.x == 3 && h.y == 7));
        assert!(hints.iter().any(|h| h.x == 3 && h.y == 6));
    }

    #[test]
    fn move_hints_flag_squares_where_the_piece_gets_taken() {
        // 黑马咬住 d5：红车走到 d5 会被白吃 → 2
        let mut g = [[EMPTY; 9]; 10];
        g[0][4] = 'k';
        g[9][3] = 'K';
        g[2][4] = 'n';
        g[8][3] = 'R';
        let hints = move_hints(&g, p(3, 8));
        let d5 = hints.iter().find(|h| h.x == 3 && h.y == 4).expect("rook can reach d5");
        assert_eq!(d5.danger, 2);

        // 换成黑车、并让红马守住 d5：黑车吃过来会被吃回，只算交换 → 1
        g[2][4] = EMPTY;
        g[0][3] = 'r';
        g[6][2] = 'N';
        let defended = move_hints(&g, p(3, 8));
        let d5 = defended
            .iter()
            .find(|h| h.x == 3 && h.y == 4)
            .expect("rook can reach d5");
        assert_eq!(d5.danger, 1);
    }

    #[test]
    fn move_hints_mark_captures_with_target_piece() {
        let mut g = [[EMPTY; 9]; 10];
        g[0][4] = 'k';
        g[9][3] = 'K';
        g[4][0] = 'r';
        g[8][0] = 'R';
        let hints = move_hints(&g, p(0, 8));
        let target = hints
            .iter()
            .find(|h| h.x == 0 && h.y == 4)
            .expect("红车应能直取黑车");
        assert_eq!(target.captured, Some('r'));
        assert_eq!(target.danger, 0);
    }
}
