import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./ipc";

/**
 * 写入系统剪贴板。
 *
 * Tauri 2 的 WebView 里 `navigator.clipboard` 在非安全上下文/无焦点时可能被拦，
 * 这里优先走 Web Clipboard API；浏览器调试环境同样可用。
 * 返回是否写入成功。
 */
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (inTauri()) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 回退：用隐藏 textarea + execCommand，覆盖 WebView 无剪贴板权限的情况。
      return legacyCopy(text);
    }
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return legacyCopy(text);
  }
}

function legacyCopy(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  ta.style.pointerEvents = "none";
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

/** 读取系统剪贴板文本；读不到时返回空串。
 * Tauri 内优先走 Rust 后端：WebView 的 navigator.clipboard.readText
 * 在 Windows(WebView2)/macOS(WKWebView) 下会被权限策略拦截而静默失败。 */
export async function readClipboardText(): Promise<string> {
  if (inTauri()) {
    try {
      return await invoke<string>("clipboard_read_text");
    } catch {
      // 后端读取失败时再退回 Web API 试一次
    }
  }
  try {
    return await navigator.clipboard.readText();
  } catch {
    return "";
  }
}
