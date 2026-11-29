//! PF 库：Java `PfOpenBook` 移植。

use std::path::Path;

use rusqlite::{params, Connection, OpenFlags};
use xq_core::Grid;

use crate::{move_from_vmove, win_rate, zobrist, BookEntry};

pub struct PfBook {
    conn: Connection,
    name: String,
}

impl PfBook {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        Ok(Self { conn, name })
    }

    pub fn source(&self) -> &str {
        &self.name
    }

    pub fn get(&mut self, grid: &Grid, red_go: bool) -> Vec<BookEntry> {
        let mut results = Vec::new();
        let key = zobrist::zobrist_key(grid, red_go, false);
        results.extend(self.query_key(key, false));
        let key = zobrist::zobrist_key(grid, red_go, true);
        results.extend(self.query_key(key, true));
        results
    }

    fn query_key(&self, key: u64, left_right_swap: bool) -> Vec<BookEntry> {
        let mut stmt = match self.conn.prepare(
            "SELECT vscore,vwin,vdraw,vlost,vmemo,vmove FROM pfBook WHERE vkey = ?1 and vvalid = 1",
        ) {
            Ok(stmt) => stmt,
            Err(e) => {
                eprintln!("PF {}: {e}", self.name);
                return Vec::new();
            }
        };
        let rows = match stmt.query_map(params![key as i64], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, i64>(5)?,
            ))
        }) {
            Ok(rows) => rows,
            Err(e) => {
                eprintln!("PF {}: {e}", self.name);
                return Vec::new();
            }
        };

        let mut results = Vec::new();
        for row in rows {
            let Ok((score, win, draw, lost, note, vmove)) = row else {
                continue;
            };
            let Some(mv) = move_from_vmove(vmove as i32, left_right_swap) else {
                continue;
            };
            let (score, win, draw, lost) =
                (score as i32, win as i32, draw as i32, lost as i32);
            results.push(BookEntry {
                mv,
                score,
                win_rate: win_rate(win, draw, lost),
                win,
                draw,
                lost,
                note,
                source: self.name.clone(),
            });
        }
        results
    }
}
