import AppKit

/// Each subscription follows the last Session to place this window's pointer. A new subscriber receives
/// the current panel even when the pointer is stationary and its animation has already finished.
@MainActor final class CursorSharing {
    private struct Watch {
        let owner: String
        let target: UInt32
        var announced: Int?
    }

    private var watches: [Int: Watch] = [:]
    var publish: (Int, Int?) -> Void = { _, _ in }

    func watch(_ id: Int, owner: String, target: UInt32) {
        watches[id] = Watch(owner: owner, target: target)
    }

    func unwatch(_ id: Int) {
        watches[id] = nil
    }

    func requested(_ target: UInt32, by owner: String?) -> Bool {
        watches.values.contains { $0.target == target && $0.owner == owner }
    }

    func update(_ panel: (UInt32, String) -> Int?) {
        for (id, watch) in watches {
            let current = panel(watch.target, watch.owner)
            if current != watch.announced {
                watches[id]?.announced = current
                publish(id, current)
            }
        }
    }
}
