//! 自动更新辅助：识别安装形态，并负责在浏览器里打开下载页。
//!
//! 实际的版本检查、下载与安装交给 `tauri-plugin-updater`（前端 `web/src/stores/update.ts` 调用），
//! 这里只补充两点插件本身给不了的信息：
//! 1. 当前运行的是「安装版」还是「便携版」——便携版没有卸载器，不能让 NSIS 安装包静默覆盖；
//! 2. 打开发布页（`tauri-plugin-opener` 的 Rust API，无需给前端开放额外权限）。

/// 当前是否为 NSIS 安装版：安装目录里一定有 `uninstall.exe`，便携包解压出来没有。
pub fn flavor() -> &'static str {
    let installed = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("uninstall.exe").exists()))
        .unwrap_or(false);
    if installed {
        "installed"
    } else {
        "portable"
    }
}

#[tauri::command]
pub fn updater_flavor() -> &'static str {
    flavor()
}

/// 只允许打开 https 链接，避免被前端拿去做任意命令执行。
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("只允许打开 https 链接".to_string());
    }
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| e.to_string())
}
