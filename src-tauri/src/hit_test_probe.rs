// Dev builds only: finds out what makes Windows 11 show its Snap Layouts menu over the header icons (issue #5).
// Windows shows that menu when the window under the cursor answers WM_NCHITTEST with HTMAXBUTTON; Mosaic and
// tao never return that for page content, so this asks the window under the cursor itself, a few times a
// second, and prints to the `npm run tauri dev` terminal whenever the answer over the main window isn't the
// ordinary "client area": which window answered (class, process), what it said, and where.
// release builds don't compile any of this (main.rs: cfg(debug_assertions))

#![cfg(all(windows, debug_assertions))]

use std::time::Duration;

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Point {
    x: i32,
    y: i32,
}

#[link(name = "user32")]
extern "system" {
    fn GetCursorPos(p: *mut Point) -> i32;
    fn WindowFromPoint(p: Point) -> isize;
    fn GetAncestor(hwnd: isize, flags: u32) -> isize;
    fn GetParent(hwnd: isize) -> isize;
    fn GetClassNameW(hwnd: isize, buf: *mut u16, max: i32) -> i32;
    fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    fn SendMessageTimeoutW(hwnd: isize, msg: u32, w: usize, l: isize, flags: u32, timeout_ms: u32, result: *mut isize) -> isize;
    fn IsZoomed(hwnd: isize) -> i32;
    fn GetWindowRect(hwnd: isize, r: *mut Rect) -> i32;
    fn GetWindowTextW(hwnd: isize, buf: *mut u16, max: i32) -> i32;
    fn IsWindowVisible(hwnd: isize) -> i32;
}

#[repr(C)]
#[derive(Default, Clone, Copy)]
struct Rect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

fn title(hwnd: isize) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

const GA_ROOT: u32 = 2;
const WM_NCHITTEST: u32 = 0x0084;
const SMTO_ABORTIFHUNG: u32 = 0x0002;
const HTTRANSPARENT: isize = -1;
const HTCLIENT: isize = 1;

fn class_name(hwnd: isize) -> String {
    let mut buf = [0u16; 128];
    let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32) };
    String::from_utf16_lossy(&buf[..n.max(0) as usize])
}

fn code_name(code: isize) -> &'static str {
    match code {
        -2 => "HTERROR",
        -1 => "HTTRANSPARENT",
        0 => "HTNOWHERE",
        1 => "HTCLIENT",
        2 => "HTCAPTION",
        3 => "HTSYSMENU",
        8 => "HTMINBUTTON",
        9 => "HTMAXBUTTON  <-- this is what opens Snap Layouts",
        10..=17 => "a resize border",
        18 => "HTBORDER",
        20 => "HTCLOSE",
        21 => "HTHELP",
        _ => "other",
    }
}

// what the window under the cursor (and, while it says "not me", each parent in turn) answers. returns
// (window that answered, its answer, the chain asked)
fn ask(start: isize, x: i32, y: i32) -> (isize, isize, String) {
    let lparam = ((y as i16 as u16 as isize) << 16) | (x as i16 as u16 as isize);
    let mut hwnd = start;
    let mut chain = String::new();
    for _ in 0..8 {
        if hwnd == 0 {
            break;
        }
        let mut res: isize = 0;
        let ok = unsafe { SendMessageTimeoutW(hwnd, WM_NCHITTEST, 0, lparam, SMTO_ABORTIFHUNG, 50, &mut res) };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
        if !chain.is_empty() {
            chain.push_str(" -> ");
        }
        chain.push_str(&format!("{:#x} [{}] pid {} = {}", hwnd, class_name(hwnd), pid, if ok == 0 { "timeout".to_string() } else { res.to_string() }));
        if ok == 0 {
            return (hwnd, HTCLIENT, chain);
        }
        if res != HTTRANSPARENT {
            return (hwnd, res, chain);
        }
        hwnd = unsafe { GetParent(hwnd) };
    }
    (hwnd, HTTRANSPARENT, chain)
}

pub fn start(main_hwnd: isize) {
    eprintln!("[hit-test probe] watching for Snap Layouts triggers over the main window (dev builds only)");
    std::thread::spawn(move || {
        let mut last = (0isize, HTCLIENT, 0i32, 0i32);
        loop {
            std::thread::sleep(Duration::from_millis(150));
            let mut p = Point::default();
            if unsafe { GetCursorPos(&mut p) } == 0 {
                continue;
            }
            let under = unsafe { WindowFromPoint(p) };
            if under == 0 {
                continue;
            }
            let root = unsafe { GetAncestor(under, GA_ROOT) };
            if root != main_hwnd {
                // another top-level window over Mosaic's area (a popout, an invisible overlay...): that one could be
                // what answers "maximize button", so it's reported too, once per window
                let mut r = Rect::default();
                let inside = unsafe { GetWindowRect(main_hwnd, &mut r) } != 0
                    && p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;
                if inside && root != last.0 {
                    let (_, code, chain) = ask(under, p.x, p.y);
                    let mut rr = Rect::default();
                    unsafe { GetWindowRect(root, &mut rr) };
                    eprintln!(
                        "[hit-test probe] at screen {},{} ANOTHER WINDOW is over Mosaic: root {:#x} [{}] \"{}\" visible {} rect {},{} to {},{}: answers {} ({})\n    asked: {}",
                        p.x, p.y, root, class_name(root), title(root), unsafe { IsWindowVisible(root) } != 0,
                        rr.left, rr.top, rr.right, rr.bottom, code, code_name(code), chain
                    );
                    last = (root, code, p.x, p.y);
                }
                continue;
            }
            let (who, code, chain) = ask(under, p.x, p.y);
            // log what isn't the ordinary client area, once per change (and every HTMAXBUTTON point)
            let interesting = code != HTCLIENT;
            let changed = who != last.0 || code != last.1;
            if interesting && (changed || (code == 9 && (p.x, p.y) != (last.2, last.3))) {
                eprintln!(
                    "[hit-test probe] at screen {},{} (maximized: {}): {} ({})\n    asked: {}",
                    p.x,
                    p.y,
                    unsafe { IsZoomed(main_hwnd) } != 0,
                    code,
                    code_name(code),
                    chain
                );
            } else if !interesting && last.1 != HTCLIENT {
                eprintln!("[hit-test probe] back to client area at {},{}", p.x, p.y);
            }
            last = (who, code, p.x, p.y);
        }
    });
}
