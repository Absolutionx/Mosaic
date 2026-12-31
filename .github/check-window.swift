import CoreGraphics
import Foundation

// Mosaic starts hidden. The frontend calls show() after initializing the webview.
// Query window metadata only, without needing permission to record the screen.
guard let pid = Int32(CommandLine.arguments[1]) else { exit(2) }
for _ in 0..<60 {
    guard kill(pid, 0) == 0 else {
        print("Mosaic exited before displaying a window")
        exit(1)
    }
    let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID)
        as? [[String: Any]] ?? []
    for window in windows {
        guard window[kCGWindowOwnerPID as String] as? Int32 == pid,
              window[kCGWindowLayer as String] as? Int == 0,
              let bounds = window[kCGWindowBounds as String] as? [String: NSNumber],
              let width = bounds["Width"], let height = bounds["Height"],
              width.intValue >= 700, height.intValue >= 450 else { continue }
        print("Mosaic window visible (\(width) x \(height))")
        exit(0)
    }
    Thread.sleep(forTimeInterval: 0.5)
}
print("No visible Mosaic main window after 30 seconds")
exit(1)
