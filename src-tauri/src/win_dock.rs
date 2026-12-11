//! Win32 external window enumeration, elevation detection, and docking (Ludiem).
//!
//! Synchronizes user-selected desktop windows into Ludiem's split panes
//! using Win32 window positioning (`SetWindowPos`) with DWM extended-frame
//! shadow compensation, avoiding the input/GPU bugs of `SetParent`.

#[derive(Clone, Debug, serde::Serialize)]
pub struct ExternalWindowInfo {
    pub hwnd: isize,
    pub title: String,
    pub process: String,
    pub pid: u32,
    pub elevated: bool,
}

#[derive(Clone, Debug)]
pub enum DockError {
    Closed,
    AccessDenied,
    Win32(String),
}

#[cfg(target_os = "windows")]
mod imp {
    use super::{DockError, ExternalWindowInfo};
    use std::ffi::c_void;
    use windows::core::{w, BOOL, HSTRING, PWSTR};
    use windows::Win32::Foundation::{
        CloseHandle, E_ACCESSDENIED, HANDLE, HWND, LPARAM, POINT, RECT,
    };
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, OpenProcessToken, QueryFullProcessImageNameW,
        WaitForSingleObject, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SYNCHRONIZE,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowRect,
        GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindow,
        IsWindowVisible, IsZoomed, SetForegroundWindow, SetWindowPos, ShowWindow, GWL_EXSTYLE,
        GW_HWNDPREV, GW_OWNER, HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW, SW_RESTORE, SW_SHOWNORMAL, WS_EX_APPWINDOW,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };

    fn to_hwnd(raw: isize) -> HWND {
        HWND(raw as *mut c_void)
    }

    pub fn is_self_elevated() -> bool {
        unsafe {
            let mut tok = HANDLE::default();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut tok).is_err() {
                return false;
            }
            let mut elev = TOKEN_ELEVATION::default();
            let mut ret_len: u32 = 0;
            let ok = GetTokenInformation(
                tok,
                TokenElevation,
                Some(&mut elev as *mut TOKEN_ELEVATION as *mut c_void),
                std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                &mut ret_len,
            )
            .is_ok();
            let _ = CloseHandle(tok);
            ok && elev.TokenIsElevated != 0
        }
    }

    fn is_pid_elevated(pid: u32, self_elevated: bool) -> bool {
        if pid == 0 {
            return false;
        }
        unsafe {
            let handle = match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
                Ok(h) => h,
                Err(e) => {
                    return e.code() == E_ACCESSDENIED;
                }
            };
            let mut tok = HANDLE::default();
            let tok_res = OpenProcessToken(handle, TOKEN_QUERY, &mut tok);
            let _ = CloseHandle(handle);
            match tok_res {
                Err(_) => !self_elevated,
                Ok(()) => {
                    let mut elev = TOKEN_ELEVATION::default();
                    let mut ret_len: u32 = 0;
                    let ok = GetTokenInformation(
                        tok,
                        TokenElevation,
                        Some(&mut elev as *mut TOKEN_ELEVATION as *mut c_void),
                        std::mem::size_of::<TOKEN_ELEVATION>() as u32,
                        &mut ret_len,
                    )
                    .is_ok();
                    let _ = CloseHandle(tok);
                    ok && elev.TokenIsElevated != 0
                }
            }
        }
    }

    fn process_name_for_pid(pid: u32) -> String {
        if pid == 0 {
            return String::new();
        }
        unsafe {
            let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
                return String::new();
            };
            let mut buf = [0u16; 512];
            let mut size = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut size,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok || size == 0 {
                return String::new();
            }
            let full = String::from_utf16_lossy(&buf[..size as usize]);
            std::path::Path::new(&full)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or(full)
        }
    }

    fn is_cloaked(hwnd: HWND) -> bool {
        let mut cloaked: u32 = 0;
        let res = unsafe {
            DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut c_void,
                std::mem::size_of::<u32>() as u32,
            )
        };
        res.is_ok() && cloaked != 0
    }

    struct EnumState {
        self_pid: u32,
        self_elevated: bool,
        out: Vec<ExternalWindowInfo>,
    }

    unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let state = &mut *(lparam.0 as *mut EnumState);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        if is_cloaked(hwnd) {
            return BOOL(1);
        }
        let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        if (ex_style & WS_EX_TOOLWINDOW.0) != 0 && (ex_style & WS_EX_APPWINDOW.0) == 0 {
            return BOOL(1);
        }
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == state.self_pid {
            return BOOL(1);
        }
        let mut cls_buf = [0u16; 128];
        let cls_len = GetClassNameW(hwnd, &mut cls_buf);
        let cls = if cls_len > 0 {
            String::from_utf16_lossy(&cls_buf[..cls_len as usize])
        } else {
            String::new()
        };
        if matches!(
            cls.as_str(),
            "Progman"
                | "WorkerW"
                | "Shell_TrayWnd"
                | "Shell_SecondaryTrayWnd"
                | "Windows.UI.Core.CoreWindow"
                | "MultitaskingViewFrame"
                | "ForegroundStaging"
                | "ApplicationFrameInputSinkWindow"
                | "DummyDWMListenerWindow"
                | "EdgeUiInputTopWndClass"
        ) {
            return BOOL(1);
        }
        let iconic = IsIconic(hwnd).as_bool();
        let mut rect = RECT::default();
        let (w, h) = if GetWindowRect(hwnd, &mut rect).is_ok() {
            (rect.right - rect.left, rect.bottom - rect.top)
        } else {
            (0, 0)
        };
        if !iconic && (w < 80 || h < 60) {
            return BOOL(1);
        }

        let process = process_name_for_pid(pid);
        let len = GetWindowTextLengthW(hwnd);
        let mut title = if len > 0 {
            let mut title_buf = vec![0u16; (len as usize) + 2];
            let got = GetWindowTextW(hwnd, &mut title_buf);
            if got > 0 {
                String::from_utf16_lossy(&title_buf[..got as usize])
                    .trim()
                    .to_string()
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        // Some frameless Qt / Direct3D apps (including CCTV viewers) have an empty
        // Win32 title on their main window; allow large unowned app windows by falling
        // back to their executable name.
        if title.is_empty() {
            let unowned = GetWindow(hwnd, GW_OWNER)
                .map(|o| o.0.is_null())
                .unwrap_or(true);
            if !iconic && unowned && w >= 200 && h >= 150 && !process.is_empty() {
                title = process.clone();
            } else {
                return BOOL(1);
            }
        }

        let elevated = is_pid_elevated(pid, state.self_elevated);
        state.out.push(ExternalWindowInfo {
            hwnd: hwnd.0 as isize,
            title,
            process,
            pid,
            elevated,
        });
        BOOL(1)
    }

    pub fn list_windows() -> Vec<ExternalWindowInfo> {
        let mut state = EnumState {
            self_pid: std::process::id(),
            self_elevated: is_self_elevated(),
            out: Vec::new(),
        };
        unsafe {
            let _ = EnumWindows(Some(enum_cb), LPARAM(&mut state as *mut EnumState as isize));
        }
        state.out.sort_by(|a, b| {
            a.process
                .to_lowercase()
                .cmp(&b.process.to_lowercase())
                .then_with(|| a.title.to_lowercase().cmp(&b.title.to_lowercase()))
        });
        state.out
    }

    pub fn is_valid(raw: isize) -> bool {
        if raw == 0 {
            return false;
        }
        unsafe { IsWindow(Some(to_hwnd(raw))).as_bool() }
    }

    pub fn is_minimized(raw: isize) -> bool {
        if raw == 0 {
            return false;
        }
        unsafe { IsIconic(to_hwnd(raw)).as_bool() }
    }

    pub fn is_topmost(raw: isize) -> bool {
        if !is_valid(raw) {
            return false;
        }
        unsafe { (GetWindowLongW(to_hwnd(raw), GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0) != 0 }
    }

    /// Returns true if `top_raw` sits in front of `bottom_raw` in the Windows Z-order.
    pub fn is_above(top_raw: isize, bottom_raw: isize) -> bool {
        if !is_valid(top_raw) || !is_valid(bottom_raw) || top_raw == bottom_raw {
            return false;
        }
        let target = to_hwnd(top_raw);
        let mut cur = to_hwnd(bottom_raw);
        unsafe {
            for _ in 0..256 {
                match GetWindow(cur, GW_HWNDPREV) {
                    Ok(prev) if !prev.0.is_null() => {
                        if prev == target {
                            return true;
                        }
                        cur = prev;
                    }
                    _ => break,
                }
            }
        }
        false
    }

    pub fn get_rect(raw: isize) -> Option<(i32, i32, i32, i32)> {
        if !is_valid(raw) {
            return None;
        }
        let mut r = RECT::default();
        unsafe { GetWindowRect(to_hwnd(raw), &mut r).ok()? };
        Some((
            r.left,
            r.top,
            (r.right - r.left).max(100),
            (r.bottom - r.top).max(100),
        ))
    }

    pub fn restore_rect(raw: isize, rect: (i32, i32, i32, i32), was_topmost: bool) {
        if !is_valid(raw) {
            return;
        }
        let h = to_hwnd(raw);
        let after = if was_topmost {
            Some(HWND_TOPMOST)
        } else {
            Some(HWND_NOTOPMOST)
        };
        unsafe {
            let _ = SetWindowPos(h, after, rect.0, rect.1, rect.2, rect.3, SWP_NOACTIVATE);
        }
    }

    pub fn client_rect_to_screen(
        host_raw: isize,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
    ) -> Option<(i32, i32, i32, i32)> {
        if !is_valid(host_raw) {
            return None;
        }
        let mut pt = POINT { x, y };
        let ok = unsafe { ClientToScreen(to_hwnd(host_raw), &mut pt).as_bool() };
        if !ok {
            return None;
        }
        Some((pt.x, pt.y, w.max(80), h.max(80)))
    }

    /// Compensate for Windows 10/11 invisible DWM shadow borders so the
    /// visible frame aligns flush with the target split pane.
    fn dwm_insets(h: HWND) -> (i32, i32, i32, i32) {
        let mut win_r = RECT::default();
        let mut ext_r = RECT::default();
        let ok_win = unsafe { GetWindowRect(h, &mut win_r).is_ok() };
        let ok_ext = unsafe {
            DwmGetWindowAttribute(
                h,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut ext_r as *mut RECT as *mut c_void,
                std::mem::size_of::<RECT>() as u32,
            )
            .is_ok()
        };
        if !ok_win || !ok_ext {
            return (0, 0, 0, 0);
        }
        let l = (ext_r.left - win_r.left).clamp(0, 24);
        let t = (ext_r.top - win_r.top).clamp(0, 24);
        let r = (win_r.right - ext_r.right).clamp(0, 24);
        let b = (win_r.bottom - ext_r.bottom).clamp(0, 24);
        (l, t, r, b)
    }

    pub fn position_docked(
        raw: isize,
        screen_rect: (i32, i32, i32, i32),
        pin_topmost: bool,
    ) -> Result<(), DockError> {
        if !is_valid(raw) {
            return Err(DockError::Closed);
        }
        let h = to_hwnd(raw);
        unsafe {
            if IsIconic(h).as_bool() || IsZoomed(h).as_bool() {
                let _ = ShowWindow(h, SW_RESTORE);
                // Give Qt/MFC/Direct3D apps (like CCTV viewers) a brief beat to finish
                // leaving maximized/minimized state before measuring DWM insets & resizing.
                for _ in 0..2 {
                    if !IsIconic(h).as_bool() && !IsZoomed(h).as_bool() {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
            }
            let (il, it, ir, ib) = if IsZoomed(h).as_bool() {
                (0, 0, 0, 0)
            } else {
                dwm_insets(h)
            };
            let x = screen_rect.0 - il;
            let y = screen_rect.1 - it;
            let w = screen_rect.2 + il + ir;
            let h_px = screen_rect.3 + it + ib;
            let (after, flags) = if pin_topmost {
                (Some(HWND_TOPMOST), SWP_NOACTIVATE | SWP_SHOWWINDOW)
            } else {
                (None, SWP_NOZORDER | SWP_NOACTIVATE | SWP_SHOWWINDOW)
            };
            SetWindowPos(h, after, x, y, w, h_px, flags).map_err(|e| {
                if e.code() == E_ACCESSDENIED {
                    DockError::AccessDenied
                } else {
                    DockError::Win32(e.to_string())
                }
            })
        }
    }

    /// Clear temporary topmost pinning (unless the window was originally topmost)
    /// and optionally tuck it behind `behind_raw` (e.g. Ludiem when a modal opens,
    /// or another desktop app when the user switches away).
    pub fn unpin_topmost(raw: isize, behind_raw: isize, was_topmost: bool) {
        if !is_valid(raw) {
            return;
        }
        let h = to_hwnd(raw);
        unsafe {
            if !was_topmost && is_topmost(raw) {
                let _ = SetWindowPos(
                    h,
                    Some(HWND_NOTOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
            if behind_raw != 0 && behind_raw != raw && is_valid(behind_raw) {
                let _ = SetWindowPos(
                    h,
                    Some(to_hwnd(behind_raw)),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        }
    }

    pub fn focus_window(raw: isize) {
        if !is_valid(raw) {
            return;
        }
        let h = to_hwnd(raw);
        unsafe {
            if IsIconic(h).as_bool() {
                let _ = ShowWindow(h, SW_RESTORE);
            }
            let _ = SetForegroundWindow(h);
        }
    }

    pub fn foreground_hwnd() -> isize {
        unsafe { GetForegroundWindow().0 as isize }
    }

    /// Launch a fresh elevated copy of this executable via the standard Windows UAC
    /// prompt (`ShellExecuteW` with `"runas"`), passing `--wait-relaunch <pid>` so
    /// the new instance waits cleanly for this one to exit before acquiring the
    /// single-instance lock. Only called on explicit user action.
    pub fn relaunch_as_admin() -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let exe_w = HSTRING::from(exe.as_os_str());
        let params_w = HSTRING::from(format!("--wait-relaunch {}", std::process::id()));
        let res = unsafe {
            ShellExecuteW(
                None,
                w!("runas"),
                &exe_w,
                &params_w,
                None,
                SW_SHOWNORMAL,
            )
        };
        if (res.0 as isize) > 32 {
            Ok(())
        } else {
            Err("cancelled".to_string())
        }
    }

    /// If started with `--wait-relaunch <old_pid>`, wait up to 6 s for the old
    /// instance to release the single-instance mutex and WebView2 profile locks.
    pub fn wait_for_relaunch_arg() {
        let mut args = std::env::args();
        let mut old_pid: Option<u32> = None;
        while let Some(a) = args.next() {
            if a == "--wait-relaunch" {
                if let Some(v) = args.next() {
                    old_pid = v.parse::<u32>().ok();
                }
                break;
            }
        }
        let Some(pid) = old_pid else {
            return;
        };
        if pid == 0 || pid == std::process::id() {
            return;
        }
        unsafe {
            if let Ok(handle) = OpenProcess(PROCESS_SYNCHRONIZE, false, pid) {
                let _ = WaitForSingleObject(handle, 6000);
                let _ = CloseHandle(handle);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    use super::{DockError, ExternalWindowInfo};

    pub fn is_self_elevated() -> bool {
        false
    }
    pub fn list_windows() -> Vec<ExternalWindowInfo> {
        Vec::new()
    }
    pub fn is_valid(_raw: isize) -> bool {
        false
    }
    pub fn is_minimized(_raw: isize) -> bool {
        false
    }
    pub fn is_topmost(_raw: isize) -> bool {
        false
    }
    pub fn is_above(_top_raw: isize, _bottom_raw: isize) -> bool {
        false
    }
    pub fn get_rect(_raw: isize) -> Option<(i32, i32, i32, i32)> {
        None
    }
    pub fn restore_rect(_raw: isize, _rect: (i32, i32, i32, i32), _was_topmost: bool) {}
    pub fn client_rect_to_screen(
        _host_raw: isize,
        _x: i32,
        _y: i32,
        _w: i32,
        _h: i32,
    ) -> Option<(i32, i32, i32, i32)> {
        None
    }
    pub fn position_docked(
        _raw: isize,
        _screen_rect: (i32, i32, i32, i32),
        _raise: bool,
    ) -> Result<(), DockError> {
        Err(DockError::Win32(
            "Window docking is only supported on Windows.".to_string(),
        ))
    }
    pub fn unpin_topmost(_raw: isize, _behind_raw: isize, _was_topmost: bool) {}
    pub fn focus_window(_raw: isize) {}
    pub fn foreground_hwnd() -> isize {
        0
    }
    pub fn relaunch_as_admin() -> Result<(), String> {
        Err("Only supported on Windows.".to_string())
    }
    pub fn wait_for_relaunch_arg() {}
}

pub use imp::*;
