import CoreGraphics
import Foundation
import Testing

@testable import CuaAnimator

private func window(_ owner: String, pid: pid_t, level: CGWindowLevel) -> [String: Any] {
    [
        kCGWindowOwnerName as String: owner,
        kCGWindowOwnerPID as String: NSNumber(value: pid),
        kCGWindowLayer as String: NSNumber(value: level),
    ]
}

@Test func pickingEndsWithTheSelectionWindowEvenWhenTheScreenshotAppStaysOpen() {
    let app = window("Screenshot", pid: 21, level: CGWindowLevelForKey(.mainMenuWindow))
    let picker = window("screencapture", pid: 22, level: CGWindowLevelForKey(.maximumWindow))
    let menu = window("screencapture", pid: 22, level: CGWindowLevelForKey(.mainMenuWindow))
    func visible(_ rows: [[String: Any]]) -> Bool {
        ScreenshotPicker.isVisible(in: rows) { pid in
            #expect(pid == 22)
            return "/usr/sbin/screencapture"
        }
    }

    #expect(!visible([app]))
    #expect(visible([app, picker]))
    #expect(visible([menu, app]))
    #expect(!visible([app]))
    #expect(visible([picker]))
    #expect(!visible([]))
}

@Test func unrelatedWindowsAndExitedOwnersDoNotSuppressFeedback() {
    let other = window("screencapture", pid: 31, level: CGWindowLevelForKey(.maximumWindow))
    let exited = window("screencapture", pid: 32, level: CGWindowLevelForKey(.maximumWindow))
    let rows = [[:], [kCGWindowOwnerName as String: "screencapture"], other, exited]
    let visible = ScreenshotPicker.isVisible(in: rows) { pid in
        pid == 31 ? "/opt/bin/screencapture" : nil
    }
    #expect(!visible)
}
