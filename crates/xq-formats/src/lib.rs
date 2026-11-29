//! 本地开局库读取：XQB、冰河 OBK、PF；棋谱模型与 PGN 读写。
//!
//! 语义与 Java 版 `com.sojourners.chess.openbook` / `manual` 包一致；
//! Zobrist 与着法编码逐位对齐 `ZobristUtils.java`。

pub mod manual;

mod obk;
mod pf;
mod policy;
mod xqb;
mod zobrist;
mod zobrist_table;

use std::fmt;
use std::path::Path;

pub use obk::{ObkBook, ObkEntry};
pub use pf::PfBook;
pub use policy::MoveRule;
pub use xqb::{xqb_key, XqbBook, XqbKey};
pub use zobrist::{move_from_vmove, zobrist_key};

use xq_core::Grid;

/// 一条库招，对应 Java `BookData`（不含界面用 `word`）。
#[derive(Clone, Debug, Default, PartialEq)]
pub struct BookEntry {
    pub mv: String,
    pub score: i32,
    pub win_rate: f64,
    pub win: i32,
    pub draw: i32,
    pub lost: i32,
    pub note: Option<String>,
    pub source: String,
}

impl fmt::Display for BookEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} {} ({})", self.mv, self.score, self.source)
    }
}

/// Java `int winRate = (int)(10000 * (win + draw/2.0) / total)` 再除以 100。
pub(crate) fn win_rate(win: i32, draw: i32, lost: i32) -> f64 {
    let total = win as i64 + draw as i64 + lost as i64;
    if total == 0 {
        return 0.0;
    }
    let value = 10000.0 * (win as f64 + draw as f64 / 2.0) / total as f64;
    (value as i32) as f64 / 100.0
}

/// `ChessBoard.stepForEngine` 的本地版：列 a-i，行 9-0。
pub(crate) fn step_for_engine(x1: i32, y1: i32, x2: i32, y2: i32) -> String {
    let mut s = String::with_capacity(4);
    s.push((b'a' + x1 as u8) as char);
    s.push((b'0' + (9 - y1) as u8) as char);
    s.push((b'a' + x2 as u8) as char);
    s.push((b'0' + (9 - y2) as u8) as char);
    s
}

/// 按扩展名打开一个本地库，规则与 Java `OpenBookManager.setLocalOpenBooks` 相同。
pub enum LocalBook {
    Xqb(XqbBook),
    Obk(ObkBook),
    Pf(PfBook),
}

impl LocalBook {
    pub fn open(path: &Path) -> Result<Self, String> {
        let path_str = path.to_string_lossy();
        if path_str.ends_with(".xqb") {
            XqbBook::open(path)
                .map(LocalBook::Xqb)
                .map_err(|e| e.to_string())
        } else if path_str.ends_with(".obk") {
            ObkBook::open(path)
                .map(LocalBook::Obk)
                .map_err(|e| e.to_string())
        } else if path_str.ends_with(".pfBook") {
            PfBook::open(path)
                .map(LocalBook::Pf)
                .map_err(|e| e.to_string())
        } else {
            Err(format!("不支持的库格式：{path_str}"))
        }
    }

    pub fn source(&self) -> &str {
        match self {
            LocalBook::Xqb(b) => b.source(),
            LocalBook::Obk(b) => b.source(),
            LocalBook::Pf(b) => b.source(),
        }
    }

    pub fn get(&mut self, grid: &Grid, red_go: bool) -> Vec<BookEntry> {
        match self {
            LocalBook::Xqb(b) => b.get(grid, red_go),
            LocalBook::Obk(b) => b.get(grid, red_go),
            LocalBook::Pf(b) => b.get(grid, red_go),
        }
    }

    /// 查库并按规则排序，对应 Java `OpenBook.query`。
    pub fn query(&mut self, grid: &Grid, red_go: bool, rule: MoveRule) -> Vec<BookEntry> {
        let mut list = self.get(grid, red_go);
        policy::sort(&mut list, rule);
        list
    }
}

/// 有序的本地库集合，对应 Java `OpenBookManager` 的本地部分。
#[derive(Default)]
pub struct LocalBooks {
    books: Vec<LocalBook>,
}

impl LocalBooks {
    /// 用给定路径重建全部读者；打不开的库跳过并返回错误说明（同 Java 行为）。
    pub fn reopen(paths: &[String]) -> (Self, Vec<String>) {
        let mut books = Vec::new();
        let mut errors = Vec::new();
        for path in paths {
            match LocalBook::open(Path::new(path)) {
                Ok(book) => books.push(book),
                Err(e) => errors.push(e),
            }
        }
        (Self { books }, errors)
    }

    pub fn is_empty(&self) -> bool {
        self.books.is_empty()
    }

    pub fn len(&self) -> usize {
        self.books.len()
    }

    /// 脱谱后不查本地库；各库先按规则排序再按库顺序拼接。
    pub fn query(
        &mut self,
        grid: &Grid,
        red_go: bool,
        off_manual: bool,
        rule: MoveRule,
    ) -> Vec<BookEntry> {
        if off_manual {
            return Vec::new();
        }
        let mut results = Vec::new();
        for book in &mut self.books {
            results.extend(book.query(grid, red_go, rule));
        }
        results
    }
}
