//! Bring a reader window to the front on Windows, reliably.
//!
//! Windows refuses `SetForegroundWindow` from a process that did not receive the
//! last user input. When prt is launched a second time (icon, exe or a PDF
//! association), the new process owns that right and passes it on with
//! `AllowSetForegroundWindow` (see `relaunch::forward`). That grant is easily
//! lost, though (timing, the window still being minimized, tao's cached
//! window state), so this does the full dance and falls back step by step:
//!
//! 1. restore when minimized, show, `SetForegroundWindow`;
//! 2. attach to the current foreground thread's input queue and retry;
//! 3. briefly toggle `HWND_TOPMOST` and retry;
//! 4. if still not in front, flash the taskbar button so the user sees it.
use tao::platform::windows::WindowExtWindows;
use tao::window::Window;
use windows_sys::Win32::{
    Foundation::HWND,
    System::Threading::{AttachThreadInput, GetCurrentThreadId},
    UI::WindowsAndMessaging::{
        BringWindowToTop, FlashWindowEx, GetForegroundWindow, GetWindowThreadProcessId, IsIconic, SetForegroundWindow,
        SetWindowPos, ShowWindow, FLASHWINFO, FLASHW_ALL, FLASHW_TIMERNOFG, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOMOVE,
        SWP_NOSIZE, SWP_SHOWWINDOW, SW_RESTORE, SW_SHOW,
    },
};

pub fn bring_to_front(window: &Window) {
    window.set_visible(true);
    let hwnd = window.hwnd() as HWND;
    if hwnd.is_null() { return; }
    unsafe {
        // tao's set_minimized(false) / set_focus() rely on cached flags that lag
        // behind the real state; ask the OS directly.
        ShowWindow(hwnd, if IsIconic(hwnd) != 0 { SW_RESTORE } else { SW_SHOW });
        if activate(hwnd) { return; }
    }
    // tao's own fallback (a synthetic Alt tap) also keeps its focus bookkeeping in sync.
    window.set_focus();
    unsafe {
        if in_front(hwnd) { return; }
        let flash = FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd,
            dwFlags: FLASHW_ALL | FLASHW_TIMERNOFG,
            uCount: 3,
            dwTimeout: 0,
        };
        FlashWindowEx(&flash);
    }
}

unsafe fn in_front(hwnd: HWND) -> bool { GetForegroundWindow() == hwnd }

unsafe fn activate(hwnd: HWND) -> bool {
    if in_front(hwnd) { return true; }
    if SetForegroundWindow(hwnd) != 0 && in_front(hwnd) { return true; }

    // Sharing the input queue with the foreground thread lifts the lock for us.
    let foreground = GetForegroundWindow();
    let current = GetCurrentThreadId();
    let other = if foreground.is_null() { 0 } else { GetWindowThreadProcessId(foreground, std::ptr::null_mut()) };
    if other != 0 && other != current && AttachThreadInput(current, other, 1) != 0 {
        BringWindowToTop(hwnd);
        SetForegroundWindow(hwnd);
        AttachThreadInput(current, other, 0);
        if in_front(hwnd) { return true; }
    }

    // Last resort: raising the z-order is always allowed; then try once more.
    let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW;
    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, flags);
    SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, flags);
    SetForegroundWindow(hwnd);
    in_front(hwnd)
}
