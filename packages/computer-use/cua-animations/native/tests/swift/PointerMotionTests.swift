// Vectors come from an independent evaluation of the pointer animation formulas; PointerChecks.cs in the
// Windows animator asserts the same numbers.
import AppKit
import Testing
@testable import CuaAnimator

private func near(_ value: Double, _ expected: Double, _ tolerance: Double = 1e-6) -> Bool {
    abs(value - expected) <= tolerance
}

@Test @MainActor func stretchFollowsTheMirrorAxisBeforeRotation() {
    let stretched = FeedbackPointer.tilt(angle: 0, axial: 1.5)
    let along = CGPoint(x: 1, y: 1).applying(stretched)
    let across = CGPoint(x: 1, y: -1).applying(stretched)
    #expect(near(along.x, 1.5) && near(along.y, 1.5) && near(across.x, 1) && near(across.y, -1))
    let turned = CGPoint(x: 1, y: 1).applying(FeedbackPointer.tilt(angle: .pi / 2, axial: 1.5))
    #expect(near(turned.x, -1.5) && near(turned.y, 1.5))
}

@Test(arguments: [
    (0, 1, 3, 0, 1), (0.04, 1, 5.204242751, 0.5, 0.898031613), (0.08, 1, 7.215419543, 1, 0.800965992),
    (0.5, 1, 19.041261233, 0.388626467, 0.097903642), (1, 1, 21, 0, 0),
    (0.5, 1.25, 23.719962425, 0.388626467, 0.097903642), (1, 1.25, 26.25, 0, 0),
])
func rippleExpandsAndFades(_ u: Double, _ size: Double, _ radius: Double, _ fade: Double, _ fill: Double) {
    let ripple = PointerMotion.ripple(u, size: size)
    #expect(near(ripple.radius, radius) && near(ripple.fade, fade) && near(ripple.fill, fill))
}

@Test(arguments: [
    (0, [25, 17, 11, 27], [8, 5, 3, 9], 37028), (1, [55, 37, 24, 62], [15, 10, 6, 19], 66340),
    (2, [47, 36, 27, 48], [9, 7, 5, 10], 39500),
])
func auraLayersAreBlurredGradients(_ layer: Int, _ center: [UInt8], _ diagonal: [UInt8], _ alpha: Int) {
    let pixels = PointerMotion.auraPixels(layer)
    func pixel(_ row: Int, _ column: Int) -> [UInt8] { Array(pixels[(row * 120 + column) * 4..<(row * 120 + column + 1) * 4]) }
    #expect(pixel(60, 60) == center && pixel(45, 75) == diagonal && pixel(0, 0) == [0, 0, 0, 0])
    #expect(stride(from: 3, to: pixels.count, by: 4).reduce(0) { $0 + Int(pixels[$1]) } == alpha)
}

private let travel = [
    PointerMotion.Sample(time: 0, x: 100, y: 100, angle: 0, spin: 0, axial: 1),
    PointerMotion.Sample(time: 0.3, x: 500, y: 100, angle: 0, spin: 0, axial: 1),
]

@Test @MainActor func firstPlacementIsImmediateAndLaterMovesTravel() {
    let pointer = FeedbackPointer()
    let cursor = pointer.layer.sublayers![1]
    pointer.move(to: CGPoint(x: 100, y: 100), samples: [])
    #expect(cursor.animationKeys() == nil)
    pointer.move(to: CGPoint(x: 500, y: 100), samples: travel)
    #expect(cursor.position == CGPoint(x: 500, y: 100) && cursor.animationKeys() == ["position"])
}

@Test @MainActor func pointerCoordinatesStartAtTheTopLeftCornerOfAnUnflippedRoot() {
    let pointer = FeedbackPointer()
    let root = CALayer()
    root.addSublayer(pointer.layer)
    pointer.prepare(size: CGSize(width: 300, height: 200), scale: 2)
    pointer.move(to: CGPoint(x: 40, y: 50), samples: [])
    let cursor = pointer.layer.sublayers![1]
    #expect(pointer.layer.convert(cursor.position, to: root) == CGPoint(x: 40, y: 150))
}

@Test @MainActor func reducedMotionActionReplacesTheOneOnScreen() async throws {
    let pointer = FeedbackPointer()
    pointer.prepare(size: CGSize(width: 300, height: 200), scale: 2)
    let effects = pointer.layer.sublayers![0]
    let cursor = pointer.layer.sublayers![1]
    let body = cursor.sublayers![2]
    pointer.still(at: CGPoint(x: 40, y: 50), pressed: true, to: CGPoint(x: 200, y: 90))
    #expect(cursor.position == CGPoint(x: 40, y: 50) && cursor.animationKeys() == nil)
    #expect(effects.sublayers?.count == 1 && body.animationKeys() == nil && body.transform.m11 == 0.89)
    let replacement = CGPoint(x: 10, y: 20)
    pointer.still(at: replacement, pressed: false)
    #expect(cursor.position == replacement && cursor.animationKeys() == nil)
    #expect(effects.sublayers == nil && body.animationKeys() == nil && body.transform.m11 == 1)
    pointer.move(to: CGPoint(x: 500, y: 20), samples: travel)
    #expect(cursor.animationKeys() == ["position"])
    pointer.still(at: replacement, pressed: true)
    #expect(cursor.animationKeys() == nil && effects.sublayers?.count == 1)
    try await GpuBorderTests.eventually(within: 2) {
        effects.sublayers == nil && body.transform.m11 == 1
    }
    // The interrupted drag must not move the pointer back to its destination.
    #expect(cursor.position == replacement)
}

@Test @MainActor func auraBreathesOnlyWhileShownWithMotion() {
    let pointer = FeedbackPointer()
    let cursor = pointer.layer.sublayers![1]
    let aura = cursor.sublayers![0]
    pointer.show(true, animated: true)
    #expect(!pointer.layer.isHidden && aura.animationKeys() == ["idle"])
    #expect(aura.sublayers!.map { $0.animationKeys()?.count ?? 0 } == [0, 1, 1])
    pointer.press(.init(times: [0, 0.075], scale: [1, 0.84], dip: [0, 1.2], glow: [0, 0.26],
                        center: [0.18, 0.18], halo: [0, 0], band: 0.38))
    pointer.ripple(size: 1)
    pointer.show(false, animated: true)
    #expect(pointer.layer.isHidden && aura.animationKeys() == nil && pointer.layer.sublayers![0].sublayers == nil)
    #expect(aura.sublayers!.allSatisfy { $0.animationKeys() == nil } && cursor.sublayers![2].animationKeys() == nil)
    pointer.show(true, animated: false)
    #expect(!pointer.layer.isHidden && aura.animationKeys() == nil)
}

@Test @MainActor func dragTetherSkipsZeroDurationAndClearsOnNextMove() {
    let pointer = FeedbackPointer()
    pointer.prepare(size: CGSize(width: 300, height: 200), scale: 2)
    let effects = pointer.layer.sublayers![0]
    pointer.move(to: CGPoint(x: 40, y: 50), samples: [])
    pointer.tether(from: CGPoint(x: 40, y: 50), to: CGPoint(x: 40, y: 50), duration: 0)
    #expect(effects.sublayers == nil)
    pointer.move(to: CGPoint(x: 200, y: 90), samples: travel)
    pointer.tether(from: CGPoint(x: 40, y: 50), to: CGPoint(x: 200, y: 90), duration: 0.3)
    #expect(effects.sublayers?.count == 1)
    pointer.move(to: CGPoint(x: 100, y: 100), samples: [])
    #expect(effects.sublayers == nil)
}

@Test @MainActor func staticDragReachesItsDestinationAndClearsItsTrace() async throws {
    let pointer = FeedbackPointer()
    pointer.prepare(size: CGSize(width: 300, height: 200), scale: 2)
    let effects = pointer.layer.sublayers![0]
    let cursor = pointer.layer.sublayers![1]
    let destination = CGPoint(x: 200, y: 90)
    pointer.still(at: CGPoint(x: 40, y: 50), pressed: true, to: destination)
    try await GpuBorderTests.eventually(within: 2) {
        cursor.position == destination && cursor.animationKeys() == nil && effects.sublayers == nil
    }
}
