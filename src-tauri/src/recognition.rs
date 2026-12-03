use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use xq_core::{board_to_fen, validate_board};
use xq_recognition::Yolo11;

/// ONNX Runtime 动态库文件名：`ort` 用的是 load-dynamic，各平台命名不同。
#[cfg(windows)]
const ORT_LIB_NAMES: &[&str] = &["onnxruntime.dll"];
#[cfg(target_os = "macos")]
const ORT_LIB_NAMES: &[&str] = &["libonnxruntime.dylib"];
#[cfg(all(not(windows), not(target_os = "macos")))]
const ORT_LIB_NAMES: &[&str] = &["libonnxruntime.so"];

/// 把某个目录下各平台可能的运行库文件名依次加入候选列表。
fn push_lib_candidates(list: &mut Vec<PathBuf>, dir: &std::path::Path) {
    for name in ORT_LIB_NAMES {
        list.push(dir.join(name));
    }
}

/// YOLO 识局：模型按需加载，失败后可在下次调用重试。
pub struct RecognitionManager {
    inner: Mutex<Option<Yolo11>>,
    model_candidates: Vec<PathBuf>,
    dll_candidates: Vec<PathBuf>,
    threads: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardInfo {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecognizeResult {
    pub fen: String,
    pub valid: bool,
    pub rows: Vec<String>,
    pub board: BoardInfo,
}

impl RecognitionManager {
    pub fn new(app: &AppHandle) -> Self {
        let resource_dir = app.path().resource_dir().ok();
        let exe_dir = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(PathBuf::from));
        let dev_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..");

        let mut model_candidates = Vec::new();
        let mut dll_candidates = Vec::new();
        if let Some(p) = env_path("XQ_YOLO_MODEL") {
            model_candidates.push(p);
        }
        if let Some(p) = env_path("XQ_ORT_DLL") {
            dll_candidates.push(p);
        }
        if let Some(dir) = resource_dir {
            model_candidates.push(dir.join("model/yolov11.onnx"));
            push_lib_candidates(&mut dll_candidates, &dir);
        }
        model_candidates.push(dev_root.join("resources/model/yolov11.onnx"));
        push_lib_candidates(&mut dll_candidates, &dev_root.join("target/ort"));
        if let Some(dir) = exe_dir {
            model_candidates.push(dir.join("model/yolov11.onnx"));
            push_lib_candidates(&mut dll_candidates, &dir);
        }

        Self {
            inner: Mutex::new(None),
            model_candidates,
            dll_candidates,
            threads: 2,
        }
    }

    pub(crate) fn with_model<T>(
        &self,
        f: impl FnOnce(&mut Yolo11) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "识别器状态异常".to_string())?;
        if guard.is_none() {
            let model = first_existing(&self.model_candidates).ok_or_else(|| {
                format!(
                    "未找到识别模型 yolov11.onnx，已查找：{}",
                    join_paths(&self.model_candidates)
                )
            })?;
            let dll = first_existing(&self.dll_candidates).ok_or_else(|| {
                format!(
                    "未找到 ONNX Runtime 运行库（Windows: onnxruntime.dll，macOS: libonnxruntime.dylib，Linux: libonnxruntime.so），已查找：{}",
                    join_paths(&self.dll_candidates)
                )
            })?;
            *guard = Some(Yolo11::from_file(model, dll, self.threads).map_err(|e| e.to_string())?);
        }
        f(guard.as_mut().expect("model initialized"))
    }
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .map(PathBuf::from)
        .filter(|p| !p.as_os_str().is_empty())
}

fn first_existing(candidates: &[PathBuf]) -> Option<&PathBuf> {
    candidates.iter().find(|p| p.is_file())
}

fn join_paths(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .map(|p| p.display().to_string())
        .collect::<Vec<_>>()
        .join("；")
}

#[tauri::command]
pub fn recognize_image(
    state: State<'_, RecognitionManager>,
    path: String,
) -> Result<RecognizeResult, String> {
    state.with_model(|model| {
        let recognized = model
            .recognize_path(&path)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "未在图片中检测到棋盘".to_string())?;
        let board = recognized.board;
        Ok(RecognizeResult {
            fen: board_to_fen(&recognized.grid, Some(true)),
            valid: validate_board(&recognized.grid),
            rows: recognized
                .grid
                .iter()
                .map(|row| row.iter().collect())
                .collect(),
            board: BoardInfo {
                x: board.x,
                y: board.y,
                w: board.w,
                h: board.h,
            },
        })
    })
}
