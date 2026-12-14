import CoreGraphics
import Foundation

/// One motion in target-window points. The sequence stays fixed when the target moves or resizes.
struct CursorCue: Equatable {
    let sequence: Int
    let from, point, end: CGPoint
    let travelMs, contactMs, dispatchMs, releaseMs: Double
    let clicks: Int
    let drag: Bool
    let reducedMotion: Bool
    let startedAt = Date().timeIntervalSince1970 * 1000
}

/// Only transients need a rectangle. AppKit frames start at the bottom left, previews at the top left.
struct CursorPanel: Equatable {
    let cue: CursorCue
    let rect: CGRect?

    init(_ cue: CursorCue, frame: CGRect, document: CGRect?) {
        self.cue = cue
        rect = document.map {
            CGRect(x: frame.minX - $0.minX, y: $0.maxY - frame.maxY, width: frame.width, height: frame.height)
        }
    }
}

/// Each subscription follows the last Session to place this window's pointer. A new subscriber receives
/// the current motion even when the pointer is stationary and its animation has already finished.
@MainActor final class CursorSharing {
    private struct Watch {
        let owner: String
        let target: UInt32
        let document: UInt32?
        var announced: CursorPanel?
    }

    private var watches: [Int: Watch] = [:]
    var publish: (Int, CursorPanel?) -> Void = { _, _ in }

    func watch(_ id: Int, owner: String, target: UInt32, document: UInt32?) {
        watches[id] = Watch(owner: owner, target: target, document: document)
    }

    func unwatch(_ id: Int) {
        watches[id] = nil
    }

    func requested(_ target: UInt32, by owner: String?) -> Bool {
        watches.values.contains { $0.target == target && $0.owner == owner }
    }

    func trackedWindows(_ targets: Set<UInt32>) -> Set<UInt32> {
        targets.union(watches.values.compactMap { targets.contains($0.target) ? $0.document : nil })
    }

    func update(_ panel: (UInt32, String, UInt32?) -> CursorPanel?) {
        for (id, watch) in watches {
            let current = panel(watch.target, watch.owner, watch.document)
            if current != watch.announced {
                watches[id]?.announced = current
                publish(id, current)
            }
        }
    }
}
