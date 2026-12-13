mod books;
mod commands;
mod engine;
mod link;
mod manual;
mod recognition;
mod review;
mod update;

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String {
    // 用安装包里的版本（tauri.conf.json，由仓库根 VERSION 同步），而不是 Cargo 版本，
    // 这样界面显示的版本和自动更新比对用的版本始终一致。
    app.package_info().version.to_string()
}

#[tauri::command]
fn ui_ready(app: tauri::AppHandle) {
    // 窗口在 tauri.conf.json 里是 visible=false：Rust 侧先把上次的尺寸/位置恢复好，
    // 前端把第一帧（主题、背景）画完再调这个命令显示窗口。
    // 这样启动时不会先露出一个默认尺寸的窗口、再跳成上次关闭时的大小。
    use tauri::Manager;
    if let Some(window) = app.get_webview_window("main") {
        // 隐藏窗口上的最大化只是样式标记：显示后再补一次 maximize，
        // 保证窗口一露出来就是上次关闭时的最大化状态（已经最大化时是空操作）。
        let maximized = window.is_maximized().unwrap_or(false);
        let _ = window.show();
        let _ = window.set_focus();
        if maximized {
            let _ = window.maximize();
        }
    }
}

/// 读取系统剪贴板文本。
/// WebView 里 navigator.clipboard.readText 在 Windows(WebView2)/macOS(WKWebView)
/// 会被权限策略拦截而静默失败，前端「从剪贴板粘贴」统一走这里。
#[tauri::command]
fn clipboard_read_text() -> Result<String, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    match clipboard.get_text() {
        Ok(text) => Ok(text),
        // 剪贴板为空或里面没有文本格式（比如只有一张图片）：按空文本返回
        Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // 记忆窗口大小/位置/最大化状态，退出时落盘，下次启动自动恢复。
        // 启动恢复（on_window_ready）这里跳过，改到 setup 里手动做：
        // 配置里的窗口是隐藏的，恢复完成、前端首帧画好后才由 ui_ready 显示。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .skip_initial_state("main")
                .build(),
        )
        .manage(engine::EngineManager::new())
        .manage(books::BookManager::new())
        .manage(link::LinkManager::new())
        .manage(review::ReviewManager::default())
        .setup(|app| {
            use tauri::Manager;
            // 把上次关闭时的窗口尺寸/位置/最大化状态恢复好，但不在这里显示窗口
            // （不带 VISIBLE 标志），等前端首帧画好调 ui_ready 再 show，避免尺寸跳变。
            {
                use tauri_plugin_window_state::{StateFlags, WindowExt};
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.restore_state(
                        StateFlags::SIZE
                            | StateFlags::POSITION
                            | StateFlags::MAXIMIZED
                            | StateFlags::FULLSCREEN,
                    );
                }
            }
            // 兜底：前端万一报错没发 ui_ready，3 秒后也把窗口显示出来，别让用户对着看不见的窗口
            {
                let handle = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    if let Some(window) = handle.get_webview_window("main") {
                        if !window.is_visible().unwrap_or(true) {
                            let _ = window.show();
                        }
                    }
                });
            }
            if xq_engine::engine_log_enabled() {
                // dev 下把引擎收发日志打到终端：> 是发给引擎的命令，< 是引擎返回的行
                eprintln!("[engine] 引擎日志已开启（RCHESS_ENGINE_LOG=0 可关闭）");
            }
            books::init(app.handle());
            app.manage(recognition::RecognitionManager::new(app.handle()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_version,
            ui_ready,
            clipboard_read_text,
            update::updater_flavor,
            update::open_external,
            commands::new_game,
            commands::play_move,
            commands::threats,
            commands::move_hints,
            engine::engine_settings,
            engine::engine_add,
            engine::engine_remove,
            engine::engine_select,
            engine::engine_set_multipv,
engine::engine_set_option,
            engine::engine_analyze,
            engine::engine_stop,
            engine::engine_shutdown,
            books::book_settings,
            books::book_add,
            books::book_remove,
            books::book_set_enabled,
            books::book_set_move_rule,
            books::book_set_off_manual,
            books::book_set_delay,
            books::book_query,
            books::cloud_book_query,
            books::cloud_book_names,
            books::master_book_lookup,
            manual::manual_open,
            manual::manual_position,
            manual::manual_repetition,
            manual::manual_save,
            manual::manual_save_as,
            manual::manual_import_file,
            manual::manual_import_text,
            manual::manual_annotate,
            manual::manual_export,
            manual::export_png,
            manual::export_gif,
            link::link_start,
            link::link_stop,
            link::link_config,
            link::link_update,
            review::review_start,
            review::review_cancel,
            review::review_rate,
            review::review_step_rate,
            review::review_probe,
            review::review_probe_cancel,
            recognition::recognize_image
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            use tauri::Manager;
            app_handle.state::<link::LinkManager>().stop();
            app_handle.state::<engine::EngineManager>().shutdown();
            // 保温的补搜引擎进程也要收掉，不留孤儿
            review::warm_shutdown();
        }
    });
}
