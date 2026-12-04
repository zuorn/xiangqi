//! Windows 前台截屏与鼠标操作（对应 `WindowsGraphLinker` 前台模式）。
//!
//! 进程已声明 per-monitor-v2 DPI 感知，所有坐标均为物理像素，无需缩放换算。

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use image::RgbImage;
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    mouse_event, GetAsyncKeyState, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, VK_LBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetWindowRect, IsWindow, SetCursorPos, WindowFromPoint,
};

fn hwnd_of(raw: isize) -> HWND {
    HWND(raw as *mut c_void)
}

fn left_button_down() -> bool {
    (unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } as u16 & 0x8000) != 0
}

fn wait_button(down: bool, stop: &AtomicBool) -> bool {
    loop {
        if stop.load(Ordering::SeqCst) {
            return false;
        }
        if left_button_down() == down {
            return true;
        }
        thread::sleep(Duration::from_millis(15));
    }
}

/// 等待用户在目标窗口上完成一次完整左键点击，返回点击处的窗口。
pub fn pick_window(stop: &AtomicBool) -> Option<isize> {
    if !wait_button(false, stop) {
        return None;
    }
    if !wait_button(true, stop) {
        return None;
    }
    if !wait_button(false, stop) {
        return None;
    }
    let mut pt = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut pt);
    }
    let hwnd = unsafe { WindowFromPoint(pt) };
    Some(hwnd.0 as isize)
}

pub fn is_window(hwnd: isize) -> bool {
    unsafe { IsWindow(Some(hwnd_of(hwnd))) }.as_bool()
}

/// 窗口屏幕矩形 (x, y, w, h)。
pub fn window_rect(hwnd: isize) -> Option<(i32, i32, i32, i32)> {
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(hwnd_of(hwnd), &mut rect) }.is_err() {
        return None;
    }
    let w = rect.right - rect.left;
    let h = rect.bottom - rect.top;
    if w <= 0 || h <= 0 {
        return None;
    }
    Some((rect.left, rect.top, w, h))
}

/// 屏幕区域截图（BGRX -> RGB）。
pub fn capture(x: i32, y: i32, w: i32, h: i32) -> Option<RgbImage> {
    if w <= 0 || h <= 0 {
        return None;
    }
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return None;
        }
        let mem = CreateCompatibleDC(Some(screen));
        let bitmap = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(mem, bitmap.into());

        let mut image = None;
        if BitBlt(mem, 0, 0, w, h, Some(screen), x, y, SRCCOPY).is_ok() {
            let mut info = BITMAPINFO::default();
            info.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let mut buf = vec![0u8; (w as usize) * (h as usize) * 4];
            let lines = GetDIBits(
                mem,
                bitmap,
                0,
                h as u32,
                Some(buf.as_mut_ptr() as *mut c_void),
                &mut info,
                DIB_RGB_COLORS,
            );
            if lines > 0 {
                let mut rgb = Vec::with_capacity((w as usize) * (h as usize) * 3);
                for px in buf.chunks_exact(4) {
                    rgb.extend_from_slice(&[px[2], px[1], px[0]]);
                }
                image = RgbImage::from_raw(w as u32, h as u32, rgb);
            }
        }

        SelectObject(mem, old);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        image
    }
}

/// 依次点击两点（对应 `mouseClickByFront`），结束后恢复原鼠标位置。
/// `click_delay` 是按下到抬起之间的停顿，`inter_gap` 是两次点击之间的固定停顿。
pub fn click(p1: (i32, i32), p2: (i32, i32), click_delay: u64, inter_gap: u64) {
    let mut origin = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut origin);
    }
    click_at(p1, click_delay);
    if inter_gap > 0 {
        thread::sleep(Duration::from_millis(inter_gap));
    }
    click_at(p2, click_delay);
    unsafe {
        let _ = SetCursorPos(origin.x, origin.y);
    }
}

fn click_at(p: (i32, i32), delay: u64) {
    unsafe {
        let _ = SetCursorPos(p.0, p.1);
        mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
        if delay > 0 {
            thread::sleep(Duration::from_millis(delay));
        }
        mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
    }
}
