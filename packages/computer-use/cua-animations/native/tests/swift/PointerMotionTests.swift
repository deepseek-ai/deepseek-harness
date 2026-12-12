// Vectors come from an independent evaluation of the pointer animation formulas; PointerChecks.cs in the
// Windows animator asserts the same numbers.
import AppKit
import Testing
@testable import CuaAnimator

private func near(_ value: Double, _ expected: Double, _ tolerance: Double = 1e-6) -> Bool {
    abs(value - expected) <= tolerance
}

@Test(arguments: [(0.49, 0), (0.5, 0.188696), (20, 0.235), (320, 0.4), (1000, 0.568909), (5000, 0.66)])
func moveDurationGrowsWithDistance(_ distance: Double, _ seconds: Double) {
    #expect(near(PointerMotion.duration(distance: distance), seconds))
}

@Test func dragSlideKeepsItsRequestedDuration() {
    #expect(PointerMotion.duration(distance: 100, drag: 1) == 0.06)
    #expect(PointerMotion.duration(distance: 100, drag: 400) == 0.4)
    #expect(PointerMotion.duration(distance: 0.2, drag: 400) == 0)
}

@Test(arguments: [
    (0, 0, 0, 16.666666667), (0.1, 0.096127278, 1.935801285, 16.464708777),
    (0.25, 0.447997064, 2.159942757, -6.325268753), (0.5, 0.814074335, 0.917652624, -3.276312296),
    (0.9, 0.994481159, 0.113710393, -1.242048152), (1, 1, 0, -1.041666667),
])
func easingSolvesTheHeadBezier(_ u: Double, _ position: Double, _ velocity: Double, _ acceleration: Double) {
    let eased = PointerMotion.ease(u)
    #expect(near(eased.position, position, 1e-8))
    #expect(near(eased.velocity, velocity, 1e-8))
    #expect(near(eased.acceleration, acceleration, 1e-8))
}

@Test func draggedBodyTiltsThenIsUprightWhenTheTipArrives() {
    let travel = PointerMotion.duration(distance: 400)
    let samples = PointerMotion.trajectory(from: (100, 100), to: (500, 100), duration: travel)
    #expect(near(travel, 0.425967) && samples.count == 120)
    let tenth = samples[10]
    #expect(near(tenth.x, 136.7760547) && near(tenth.angle, 0.062458381) && near(tenth.spin, 2.915682825))
    #expect(near(tenth.axial, 0.768995467))
    #expect(near(samples[40].angle, 0.514286098) && near(samples[40].axial, 0.808743109))
    #expect(near(samples.map(\.angle).max()!, 0.524206))
    let arrival = PointerMotion.state(samples, at: travel)
    #expect(abs(arrival.angle) < 0.0005 && abs(arrival.spin) < 0.02 && abs(arrival.x - 500) < 0.01)
    #expect(samples.last == PointerMotion.Sample(time: 119.0 / 240, x: 500, y: 100, angle: 0, spin: 0, axial: 1))

    let down = PointerMotion.trajectory(
        from: (100, 100), to: (100, 700), duration: PointerMotion.duration(distance: 600))
    #expect(near(down.map(\.angle).min()!, -1.054227) && down.count == 134)
    let short = PointerMotion.trajectory(
        from: (300, 300), to: (320, 300), duration: PointerMotion.duration(distance: 20))
    #expect(near(short.map(\.angle).max()!, 0.014257) && short.count == 66)
}

@Test func interruptedBodyContinuesFromItsState() {
    let first = PointerMotion.trajectory(
        from: (100, 100), to: (500, 100), duration: PointerMotion.duration(distance: 400))
    let state = PointerMotion.state(first, at: 0.1)
    #expect(near(state.x, 265.741542096) && near(state.angle, 0.307343169) && near(state.spin, 4.469752298))
    let second = PointerMotion.trajectory(
        from: (state.x, state.y), to: (state.x, 400),
        duration: PointerMotion.duration(distance: 400 - state.y), state: (state.angle, state.spin, state.axial))
    #expect(second.count == 112 && near(second[10].angle, 0.395887843) && near(second[10].axial, 0.718244785))
    #expect(second.last!.angle == 0 && second.last!.axial == 1)
}

@Test func stretchIsCappedAndCompressesLess() {
    let seconds = PointerMotion.duration(distance: hypot(800, 800))
    let tipFirst = PointerMotion.trajectory(from: (900, 900), to: (100, 100), duration: seconds)
    let tailFirst = PointerMotion.trajectory(from: (100, 100), to: (900, 900), duration: seconds)
    #expect(near(tipFirst.map(\.axial).max()!, 1.499903821) && tipFirst.map(\.axial).min()! == 1)
    #expect(near(tailFirst.map(\.axial).min()!, 0.666730786) && tailFirst.map(\.axial).max()! == 1)
    #expect(tipFirst.allSatisfy { abs($0.angle) < 1e-12 })
}

@Test @MainActor func stretchFollowsTheMirrorAxisBeforeRotation() {
    let stretched = FeedbackPointer.tilt(angle: 0, axial: 1.5)
    let along = CGPoint(x: 1, y: 1).applying(stretched)
    let across = CGPoint(x: 1, y: -1).applying(stretched)
    #expect(near(along.x, 1.5) && near(along.y, 1.5) && near(across.x, 1) && near(across.y, -1))
    let turned = CGPoint(x: 1, y: 1).applying(FeedbackPointer.tilt(angle: .pi / 2, axial: 1.5))
    #expect(near(turned.x, -1.5) && near(turned.y, 1.5))
}

@Test func clickPressesReboundsAndSweepsItsGlow() {
    let click = PointerMotion.press(from: 1, count: 1, hold: nil)
    #expect(near(click.times.last!, 0.245) && click.times.count == 31 && click.band == 0.38)
    #expect(near(click.scale[3], 0.905572118) && near(click.dip[3], 0.708209114))
    #expect(near(click.times[9], 0.075) && near(click.scale[9], 0.84) && near(click.dip[9], 1.2))
    #expect(near(click.scale[19], 1.034462576) && near(click.dip[19], 0.172465177))
    #expect(near(click.glow[19], 0.367711372) && near(click.center[19], 0.709179786))
    #expect(click.glow[0] == 0 && near(click.center[0], -0.266) && near(click.center.last!, 1.266))
    #expect(near(click.scale.last!, 1) && near(click.dip.last!, 0) && near(click.glow.last!, 0))
    #expect(click.glow.max()! <= 0.42 && click.scale.max()! < 1.036 && click.halo.allSatisfy { $0 == 0 })
    let resumed = PointerMotion.press(from: 0.9, count: 1, hold: nil)
    #expect(resumed.scale[0] == 0.9 && near(resumed.dip[0], 0.75) && near(resumed.scale[3], 0.864589544))
}

@Test func doubleClickLiftsPartlyBetweenItsTaps() {
    let double = PointerMotion.press(from: 1, count: 2, hold: nil)
    #expect(near(double.times.last!, 0.3635) && double.times.count == 47)
    #expect(near(double.times[17], 0.135) && near(double.scale[17], 0.952) && near(double.dip[17], 0.36))
    #expect(near(double.glow[17], 0, 1e-9))
    #expect(near(double.times[25], 0.1935) && near(double.scale[25], 0.84) && near(double.dip[25], 1.2))
    #expect(near(double.scale.last!, 1) && near(double.center.last!, 1.266))
}

@Test func heldPressPulsesItsGlowAndHalo() {
    let held = PointerMotion.press(from: 1, count: 1, hold: 1)
    #expect(near(held.times.last!, 1.245) && held.times.count == 61 && held.band == 0.58)
    #expect(near(held.glow[9], 0.26) && held.halo[9] == 0 && held.center[9] == 0.18)
    #expect(near(held.times[16], 0.075 + 7.0 / 30) && held.scale[16] == held.scale[9] && near(held.dip[16], 1.2))
    #expect(near(held.glow[16], 0.258027771) && near(held.halo[16], 11.483626909))
    #expect(near(held.times[39], 1.075) && held.halo[39] > 0 && held.halo[40] == 0)
    #expect(near(held.glow[49], 0.131581439) && near(held.center[49], 0.713333333))
    #expect(near(held.scale.last!, 1) && near(held.center.last!, 1.30))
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

@Test func inputDispatchWaitsForTheLastContact() {
    #expect(PointerMotion.contacts(count: 0).isEmpty && PointerMotion.hold(count: 0) == 0)
    #expect(PointerMotion.contacts(count: 1).map(\.at) == [0.075] && PointerMotion.hold(count: 1) == 0.075)
    let double = PointerMotion.contacts(count: 2)
    #expect(near(double[1].at, 0.1935, 1e-12) && double.map(\.size) == [1, 1.25])
    #expect(near(PointerMotion.hold(count: 2), 0.1935, 1e-12))
    #expect(near(PointerMotion.hold(count: 1, drag: true), 0.075 + 0.2, 1e-12))
}

@Test func onlyPressesDelayTheNextAction() {
    #expect(PointerMotion.cooldown(elapsed: 0, pressed: true) == 0.2)
    #expect(near(PointerMotion.cooldown(elapsed: 0.05, pressed: true), 0.15, 1e-12))
    #expect(PointerMotion.cooldown(elapsed: 0.2, pressed: true) == 0)
    #expect(PointerMotion.cooldown(elapsed: 30, pressed: true) == 0)
    #expect(PointerMotion.cooldown(elapsed: 0, pressed: false) == 0)
    #expect(PointerMotion.cooldown(elapsed: 0, pressed: false, releaseDelay: 0.5) == 0)
    #expect(near(PointerMotion.cooldown(elapsed: 0, pressed: true, releaseDelay: 0.4), 0.6, 1e-12))
    #expect(near(PointerMotion.cooldown(elapsed: 0.4, pressed: true, releaseDelay: 0.4), 0.2, 1e-12))
    #expect(near(PointerMotion.cooldown(elapsed: 0.5, pressed: true, releaseDelay: 0.4), 0.1, 1e-12))
    #expect(near(PointerMotion.cooldown(elapsed: 0.6, pressed: true, releaseDelay: 0.4), 0, 1e-12))
    #expect(PointerMotion.cooldown(elapsed: 0.7, pressed: true, releaseDelay: 0.4) == 0)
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

@Test @MainActor func firstPlacementIsImmediateAndLaterMovesTravel() {
    let pointer = FeedbackPointer()
    let cursor = pointer.layer.sublayers![1]
    #expect(pointer.move(to: CGPoint(x: 100, y: 100)) == 0 && cursor.animationKeys() == nil)
    #expect(near(pointer.move(to: CGPoint(x: 500, y: 100)), 0.425967))
    #expect(cursor.position == CGPoint(x: 500, y: 100) && cursor.animationKeys() == ["position"])
}

@Test @MainActor func pointerCoordinatesStartAtTheTopLeftCornerOfAnUnflippedRoot() {
    let pointer = FeedbackPointer()
    let root = CALayer()
    root.addSublayer(pointer.layer)
    pointer.prepare(size: CGSize(width: 300, height: 200), scale: 2)
    _ = pointer.move(to: CGPoint(x: 40, y: 50))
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
    #expect(pointer.move(to: CGPoint(x: 500, y: 20)) > 0)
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
    pointer.press(count: 1, hold: nil)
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
    _ = pointer.move(to: CGPoint(x: 40, y: 50))
    pointer.tether(from: CGPoint(x: 40, y: 50), to: CGPoint(x: 40, y: 50), duration: 0)
    #expect(effects.sublayers == nil)
    let slide = pointer.move(to: CGPoint(x: 200, y: 90), drag: 300)
    pointer.tether(from: CGPoint(x: 40, y: 50), to: CGPoint(x: 200, y: 90), duration: slide)
    #expect(effects.sublayers?.count == 1)
    _ = pointer.move(to: CGPoint(x: 100, y: 100))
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
