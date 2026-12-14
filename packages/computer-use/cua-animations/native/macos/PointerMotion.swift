import Foundation

/// Virtual pointer curves and timings. Every function is pure; the Windows animator's `PointerMotion.cs` mirrors
/// them and both test suites share their vectors.
enum PointerMotion {
    /// Pointer state at `time` seconds into a head move. `angle` is in radians, clockwise in window coordinates.
    struct Sample: Equatable, Sendable {
        var time, x, y, angle, spin, axial: Double
    }

    /// Seconds a drag holds its press before sliding.
    static let grip = 0.2

    /// Seconds a head move across `distance` points takes; a drag slide lasts its requested `milliseconds`.
    /// Under half a point the pointer is placed directly and the result is zero.
    static func duration(distance: Double, drag milliseconds: Int? = nil) -> Double {
        guard distance >= 0.5 else { return 0 }
        if let milliseconds { return max(0.06, Double(milliseconds) / 1000) }
        return 0.4 * min(1.65, max(0.4, 0.45 + 0.55 * (distance / 320).squareRoot()))
    }

    /// cubic-bezier(0.2, 0, 0.2, 1) at progress `u`: eased position and its first two derivatives in `u`.
    static func ease(_ u: Double) -> (position: Double, velocity: Double, acceleration: Double) {
        let u = min(1, max(0, u))
        var s = u
        for _ in 0..<8 {
            s = min(1, max(0, s - (s * (0.6 + s * (s - 0.6)) - u) / max(0.08, 0.6 - 1.2 * s + 3 * s * s)))
        }
        let dx = max(0.08, 0.6 - 1.2 * s + 3 * s * s)
        let dy = 6 * s * (1 - s)
        return (s * s * (3 - 2 * s), dy / dx, ((6 - 12 * s) * dx - dy * (6 * s - 1.2)) / (dx * dx * dx))
    }

    /// Integrate a straight head move lasting `duration` seconds at 240 Hz: the body trails the tip, stretches
    /// along its mirror axis, and is upright and unstretched in the last sample, which can fall after the tip
    /// arrives. `state` continues a body that an earlier move left in motion.
    static func trajectory(
        from start: (x: Double, y: Double), to end: (x: Double, y: Double), duration: Double,
        state: (angle: Double, spin: Double, axial: Double) = (0, 0, 1)
    ) -> [Sample] {
        let h = 1.0 / 240
        let dx = end.x - start.x
        let dy = end.y - start.y
        var (angle, spin, axial) = state
        var samples = [Sample(time: 0, x: start.x, y: start.y, angle: angle, spin: spin, axial: axial)]
        while true {
            let time = Double(samples.count) * h
            let moving = time - h < duration
            let u = min(1, time / duration)
            let eased = ease(u)
            let speed = moving ? eased.velocity / duration : 0
            let acceleration = moving ? eased.acceleration / (duration * duration) : 0
            let axis = angle + .pi / 4
            let drive = (-dx * sin(axis) + dy * cos(axis)) * (-0.065 * speed - 0.0015 * acceleration)
            let restore = 20 + 380 * pow(u, 1.5)
            spin += h * (drive - restore * tanh(angle / 0.06) - 12 * spin)
            if moving, angle * spin < 0 {
                // Returning no faster than twice the mean rate reaches upright as the move ends.
                let cap = 2 * abs(angle) / max(h, duration - time)
                spin = min(cap, max(-cap, spin))
            }
            let turned = angle + h * spin
            let crossed = angle != 0 && angle * turned <= 0 && abs(drive) <= restore
            let settled = !moving && abs(turned) < 0.0005 && abs(spin) < 0.005
            (angle, spin) = crossed || settled ? (0, 0) : (turned, spin)
            let forward = -speed * (dx * cos(axis) + dy * sin(axis))
            let stretch = 1 + tanh(forward * 0.00072 / 0.5) * (forward >= 0 ? 0.5 : 0.5 * 2 / 3)
            axial += (stretch - axial) * (1 - exp(-h / 0.020))
            if !moving, abs(axial - 1) < 0.0005 { axial = 1 }
            let rest = !moving && angle == 0 && spin == 0 && axial == 1
            if rest || time > duration + 0.5 {
                samples.append(Sample(time: time, x: end.x, y: end.y, angle: 0, spin: 0, axial: 1))
                return samples
            }
            samples.append(
                Sample(
                    time: time, x: start.x + dx * eased.position, y: start.y + dy * eased.position, angle: angle,
                    spin: spin, axial: axial))
        }
    }

    /// The sample of `trajectory` nearest to `time`, or its last one once the move has settled.
    static func state(_ trajectory: [Sample], at time: Double) -> Sample {
        trajectory[min(trajectory.count - 1, max(0, Int((time * 240).rounded())))]
    }

    /// Keyframes of one press: equally indexed samples of every animated value.
    struct PressTrack: Sendable {
        var times: [Double] = []
        var scale: [Double] = []
        /// Inward offset in points along the mirror axis.
        var dip: [Double] = []
        /// Glow opacity, and the middle of its gradient from head (0) to tail (1); it spans `center ± band`.
        var glow: [Double] = []
        var center: [Double] = []
        /// Held-halo radius in points; zero while the halo is hidden.
        var halo: [Double] = []
        var band: Double
    }

    /// Sample the press of `count` taps, or of one tap held for `hold` seconds, starting from scale `start`.
    /// A tap sweeps the glow from head to tail; a hold keeps it near the head and shows the halo.
    static func press(from start: Double, count: Int, hold: Double?) -> PressTrack {
        var track = PressTrack(band: hold == nil ? 0.38 : 0.58)
        let band = track.band
        var began = 0.0
        var scale = start
        var dip = max(0, 1.2 * (1 - start) / 0.16)
        func add(_ time: Double, _ glow: (Double, Double), _ halo: Double = 0) {
            track.times.append(time)
            track.scale.append(scale)
            track.dip.append(dip)
            track.glow.append(glow.0)
            track.center.append(glow.1)
            track.halo.append(halo)
        }
        func sweep(_ time: Double, _ begin: Double, _ length: Double) -> (Double, Double) {
            let u = min(1, max(0, (time - begin) / length))
            return (0.42 * pow(max(0, sin(.pi * u)), 1.4), -0.7 * band + u * (1 + 1.4 * band))
        }
        // `value` maps phase progress and the scale and dip at its start to (scale, dip, glow, halo).
        func phase(
            _ seconds: Double, rate: Double = 120,
            _ value: (Double, Double, Double) -> (Double, Double, (Double, Double), Double)
        ) {
            let steps = max(1, Int((seconds * rate).rounded(.up)))
            let from = (scale, dip)
            for step in 1...steps {
                let t = Double(step) / Double(steps)
                let (nextScale, nextDip, glow, halo) = value(t, from.0, from.1)
                (scale, dip) = (nextScale, nextDip)
                add(began + t * seconds, glow, halo)
            }
            began += seconds
        }
        func down(_ seconds: Double, _ glow: (Double, Double) -> (Double, Double)) {
            let begin = began
            phase(seconds) { t, from, _ in
                let next = from + (0.84 - from) * (1 - pow(1 - t, 2.2))
                return (next, max(0, 1.2 * (1 - next) / 0.16), glow(t, begin + t * seconds), 0)
            }
        }
        func up(_ seconds: Double, to rest: Double, rebound: Double, _ glow: (Double, Double) -> (Double, Double)) {
            let begin = began
            phase(seconds) { t, from, depth in
                let e = 1 - pow(1 - t, 3)
                return (
                    from + (rest - from) * e + rebound * sin(.pi * t) * (1 - t) * 2.2,
                    depth + (1.2 * (1 - rest) / 0.16 - depth) * e, glow(t, begin + t * seconds), 0
                )
            }
        }
        if let hold {
            add(0, (0, 0.18))
            down(0.075) { t, _ in (0.26 * t, 0.18) }
            phase(hold, rate: 30) { t, from, depth in
                let pulse = sin(5.2 * t * hold)
                return (from, depth, (0.26 * (0.88 + 0.12 * pulse), 0.18), 10.5 * (1 + 0.1 * pulse))
            }
            up(0.17, to: 1, rebound: 0.05) { t, _ in (0.315 * pow(1 - t, 1.35), 0.18 + 1.12 * t) }
        } else if count == 2 {
            add(0, sweep(0, 0, 0.135))
            down(0.075) { _, time in sweep(time, 0, 0.135) }
            up(0.06, to: 0.952, rebound: 0) { _, time in sweep(time, 0, 0.135) }
            down(0.0585) { _, time in sweep(time, 0.135, 0.2285) }
            up(0.17, to: 1, rebound: 0.05) { _, time in sweep(time, 0.135, 0.2285) }
        } else {
            add(0, sweep(0, 0, 0.245))
            down(0.075) { _, time in sweep(time, 0, 0.245) }
            up(0.17, to: 1, rebound: 0.05) { _, time in sweep(time, 0, 0.245) }
        }
        return track
    }

    /// Ripple radius in points, ring opacity and fill opacity at progress `u` of its 680 ms.
    static func ripple(_ u: Double, size: Double) -> (radius: Double, fade: Double, fill: Double) {
        let fade = u < 0.08 ? u / 0.08 : pow(1 - (u - 0.08) / 0.92, 1.55)
        return (3 + (21 * size - 3) * (1 - pow(1 - u, 3.2)), fade, pow(max(0, 1 - 1.45 * u), 1.8))
    }

    /// Press bottoms of `count` taps in seconds after arrival, each with the size of the ripple it spawns.
    static func contacts(count: Int) -> [(at: Double, size: Double)] {
        if count < 1 { return [] }
        return count == 1 ? [(0.075, 1)] : [(0.075, 1), (0.075 + 0.06 + 0.0585, 1.25)]
    }

    /// Seconds after arrival at which the real input event may be dispatched: the last press bottom, or for a
    /// drag the end of its grip before the slide starts. A move (`count` 0) dispatches on arrival.
    static func hold(count: Int, drag: Bool = false) -> Double {
        (contacts(count: count).last?.at ?? 0) + (drag ? grip : 0)
    }

    /// Seconds an action requested `elapsed` seconds after the previous dispatch waits before it starts moving.
    /// Only an action that `pressed` delays the next one: for its `releaseDelay` (a click's hold or a drag's
    /// slide) plus the 200 ms in which its release and ripple play in place.
    static func cooldown(elapsed: Double, pressed: Bool, releaseDelay: Double = 0) -> Double {
        guard pressed else { return 0 }
        return max(0, max(0, releaseDelay) + 0.2 - elapsed)
    }

    /// Aura layers from bottom to top: ellipse scale of the 76 pt container and gradient stops as
    /// (offset, red, green, blue, alpha), where offset 1 is the corner of the layer's box.
    static let aura: [(sx: Double, sy: Double, stops: [(Double, Double, Double, Double, Double)])] = [
        (1.06, 0.95, [(0, 106, 163, 233, 0.14), (0.35, 78, 133, 211, 0.04), (0.72, 78, 133, 211, 0)]),
        (0.92, 0.78, [(0, 106, 163, 233, 0.34), (0.26, 78, 133, 211, 0.16), (0.66, 78, 133, 211, 0)]),
        (0.81, 0.73, [(0, 142, 191, 248, 0.28), (0.30, 142, 191, 248, 0.10), (0.65, 142, 191, 248, 0)]),
    ]
    /// Width and height of an aura layer image in points; the blurred gradient fades out inside it.
    static let auraSize = 120

    /// One aura layer after its 5 pt Gaussian blur: premultiplied BGRA rows, one pixel per point, centered.
    static func auraPixels(_ layer: Int) -> [UInt8] {
        let size = auraSize
        let (sx, sy, stops) = aura[layer]
        var image = [Double](repeating: 0, count: size * size * 4)
        for row in 0..<size {
            for column in 0..<size {
                let x = (Double(column) + 0.5 - Double(size) / 2) / (38 * sx * 2.0.squareRoot())
                let y = (Double(row) + 0.5 - Double(size) / 2) / (38 * sy * 2.0.squareRoot())
                let offset = (x * x + y * y).squareRoot()
                guard let next = stops.firstIndex(where: { $0.0 > offset }) else { continue }
                let (a, b) = (stops[next - 1], stops[next])
                let t = (offset - a.0) / (b.0 - a.0)
                let alpha = a.4 + (b.4 - a.4) * t
                let pixel = (row * size + column) * 4
                image[pixel] = (a.3 * a.4 + (b.3 * b.4 - a.3 * a.4) * t) / 255
                image[pixel + 1] = (a.2 * a.4 + (b.2 * b.4 - a.2 * a.4) * t) / 255
                image[pixel + 2] = (a.1 * a.4 + (b.1 * b.4 - a.1 * a.4) * t) / 255
                image[pixel + 3] = alpha
            }
        }
        let kernel = (-15...15).map { exp(-Double($0 * $0) / 50) }
        let weight = kernel.reduce(0, +)
        for step in [4, size * 4] {
            var blurred = [Double](repeating: 0, count: image.count)
            for index in image.indices {
                let line = step == 4 ? index / 4 % size : index / (size * 4)
                var sum = 0.0
                for tap in max(-15, -line)...min(15, size - 1 - line) {
                    sum += image[index + tap * step] * kernel[tap + 15]
                }
                blurred[index] = sum / weight
            }
            image = blurred
        }
        return image.map { UInt8((min(1, $0) * 255).rounded()) }
    }
}
