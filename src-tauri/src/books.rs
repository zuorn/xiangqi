use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use xq_core::{fen_to_board, translate, Grid};
use xq_formats::{BookEntry, LocalBook, LocalBooks, MoveRule};

const MAX_DELAY_MS: u64 = 600_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct BookSettings {
    pub enabled: bool,
    pub books: Vec<String>,
    pub move_rule: String,
    pub off_manual_steps: u32,
    pub delay_start: u64,
    pub delay_end: u64,
}

impl Default for BookSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            books: Vec::new(),
            move_rule: MoveRule::BestScore.as_str().to_string(),
            off_manual_steps: 9999,
            delay_start: 0,
            delay_end: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookHit {
    pub mv: String,
    pub cn: String,
    pub score: i32,
    pub win_rate: f64,
    pub win: i32,
    pub draw: i32,
    pub lost: i32,
    pub note: Option<String>,
    pub source: String,
}

pub struct BookManager {
    books: Mutex<LocalBooks>,
}

impl BookManager {
    pub fn new() -> Self {
        Self {
            books: Mutex::new(LocalBooks::default()),
        }
    }

    pub fn reload(&self, paths: &[String]) {
        let (books, errors) = LocalBooks::reopen(paths);
        for e in errors {
            eprintln!("book open failed: {e}");
        }
        *self.books.lock().unwrap() = books;
    }

    pub fn query(
        &self,
        grid: &Grid,
        red_go: bool,
        off_manual: bool,
        rule: MoveRule,
    ) -> Vec<BookEntry> {
        self.books.lock().unwrap().query(grid, red_go, off_manual, rule)
    }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|_| "save_failed".to_string())?;
    Ok(dir.join("books.json"))
}

pub(crate) fn load_settings(app: &AppHandle) -> BookSettings {
    settings_path(app)
        .ok()
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_settings(app: &AppHandle, s: &BookSettings) -> Result<(), String> {
    let path = settings_path(app)?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|_| "save_failed".to_string())?;
    }
    let json = serde_json::to_string_pretty(s).map_err(|_| "save_failed".to_string())?;
    fs::write(path, json).map_err(|_| "save_failed".to_string())
}

pub(crate) fn rule_of(settings: &BookSettings) -> MoveRule {
    MoveRule::parse(&settings.move_rule).unwrap_or_default()
}

pub fn init(app: &AppHandle) {
    let settings = load_settings(app);
    app.state::<BookManager>().reload(&settings.books);
}

#[tauri::command]
pub fn book_settings(app: AppHandle) -> Result<BookSettings, String> {
    Ok(load_settings(&app))
}

#[tauri::command]
pub fn book_add(
    app: AppHandle,
    manager: State<BookManager>,
    path: String,
) -> Result<BookSettings, String> {
    let trimmed = path.trim().to_string();
    if trimmed.is_empty() {
        return Err("bad_path".into());
    }
    let mut settings = load_settings(&app);
    if settings
        .books
        .iter()
        .any(|p| p.eq_ignore_ascii_case(&trimmed))
    {
        return Ok(settings);
    }
    LocalBook::open(Path::new(&trimmed)).map_err(|_| "open_failed".to_string())?;
    settings.books.push(trimmed);
    save_settings(&app, &settings)?;
    manager.reload(&settings.books);
    Ok(settings)
}

#[tauri::command]
pub fn book_remove(
    app: AppHandle,
    manager: State<BookManager>,
    path: String,
) -> Result<BookSettings, String> {
    let mut settings = load_settings(&app);
    settings.books.retain(|p| p != &path);
    save_settings(&app, &settings)?;
    manager.reload(&settings.books);
    Ok(settings)
}

#[tauri::command]
pub fn book_set_enabled(app: AppHandle, enabled: bool) -> Result<BookSettings, String> {
    let mut settings = load_settings(&app);
    settings.enabled = enabled;
    save_settings(&app, &settings)?;
    Ok(settings)
}

#[tauri::command]
pub fn book_set_move_rule(app: AppHandle, rule: String) -> Result<BookSettings, String> {
    let rule = MoveRule::parse(&rule).ok_or_else(|| "bad_rule".to_string())?;
    let mut settings = load_settings(&app);
    settings.move_rule = rule.as_str().to_string();
    save_settings(&app, &settings)?;
    Ok(settings)
}

#[tauri::command]
pub fn book_set_off_manual(app: AppHandle, value: u32) -> Result<BookSettings, String> {
    let mut settings = load_settings(&app);
    settings.off_manual_steps = value.min(9999);
    save_settings(&app, &settings)?;
    Ok(settings)
}

#[tauri::command]
pub fn book_set_delay(app: AppHandle, start: u64, end: u64) -> Result<BookSettings, String> {
    let mut settings = load_settings(&app);
    settings.delay_start = start.min(MAX_DELAY_MS);
    settings.delay_end = end.min(MAX_DELAY_MS);
    save_settings(&app, &settings)?;
    Ok(settings)
}

#[tauri::command]
pub fn book_query(
    app: AppHandle,
    manager: State<BookManager>,
    fen: String,
    off_manual: bool,
) -> Result<Vec<BookHit>, String> {
    let settings = load_settings(&app);
    if !settings.enabled {
        return Ok(Vec::new());
    }
    let grid = fen_to_board(&fen).ok_or_else(|| "bad_fen".to_string())?;
    let red_go = !matches!(fen.split_whitespace().nth(1), Some("b"));
    Ok(manager
        .query(&grid, red_go, off_manual, rule_of(&settings))
        .into_iter()
        .map(|e| BookHit {
            cn: translate(&grid, &e.mv, false),
            mv: e.mv,
            score: e.score,
            win_rate: e.win_rate,
            win: e.win,
            draw: e.draw,
            lost: e.lost,
            note: e.note,
            source: e.source,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_java_properties() {
        let s = BookSettings::default();
        assert!(s.enabled);
        assert!(s.books.is_empty());
        assert_eq!(s.move_rule, "BEST_SCORE");
        assert_eq!(s.off_manual_steps, 9999);
        assert_eq!((s.delay_start, s.delay_end), (0, 0));
    }

    #[test]
    fn partial_json_keeps_defaults() {
        let s: BookSettings = serde_json::from_str(r#"{"books":["a.xqb"]}"#).unwrap();
        assert!(s.enabled);
        assert_eq!(s.books, ["a.xqb"]);
        assert_eq!(s.off_manual_steps, 9999);
        assert_eq!(rule_of(&s), MoveRule::BestScore);
    }

    #[test]
    fn unknown_rule_falls_back_to_best_score() {
        let s: BookSettings =
            serde_json::from_str(r#"{"moveRule":"WHATEVER"}"#).unwrap();
        assert_eq!(rule_of(&s), MoveRule::BestScore);
    }
}
