import Foundation

/// Native playback data. Track times are seconds, action offsets are milliseconds from the first frame.
enum PointerMotion {
    struct Sample: Decodable, Sendable {
        let time, x, y, angle, spin, axial: Double
    }

    struct PressTrack: Decodable, Sendable {
        let times, scale, dip, glow, center, halo: [Double]
        let band: Double

        var valid: Bool {
            times.count > 1 && [scale, dip, glow, center, halo].allSatisfy { $0.count == times.count }
        }
    }

    struct Plan: Decodable, Sendable {
        let travelMs, contactMs, dispatchMs, releaseMs, restMs: Double
        let approach, slide: [Sample]
        let press: PressTrack?

        var valid: Bool {
            travelMs >= 0 && contactMs >= travelMs && dispatchMs >= contactMs && releaseMs >= dispatchMs
                && restMs >= 0 && press?.valid != false
        }
    }

    /// Ripple radius in points, ring opacity and fill opacity at progress `u` of its 680 ms.
    static func ripple(_ u: Double, size: Double) -> (radius: Double, fade: Double, fill: Double) {
        let fade = u < 0.08 ? u / 0.08 : pow(1 - (u - 0.08) / 0.92, 1.55)
        return (3 + (21 * size - 3) * (1 - pow(1 - u, 3.2)), fade, pow(max(0, 1 - 1.45 * u), 1.8))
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
