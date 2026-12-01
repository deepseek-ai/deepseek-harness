// Check the shared helper for session-wide input subscriptions.
import CoreGraphics
import Foundation

let arguments = CommandLine.arguments
if arguments.count == 3 && arguments[1] == "--has-listener", let pid = Int32(arguments[2]) {
    var count: UInt32 = 0
    guard CGGetEventTapList(0, nil, &count) == .success else { exit(4) }
    var taps = Array(repeating: CGEventTapInformation(), count: Int(count) + 1)
    guard CGGetEventTapList(UInt32(taps.count), &taps, &count) == .success else { exit(4) }
    print(taps.prefix(Int(count)).contains {
        $0.tappingProcess == pid && $0.tapPoint == .cgAnnotatedSessionEventTap && $0.options == .listenOnly
    } ? "yes" : "no")
    exit(0)
}
exit(1)
