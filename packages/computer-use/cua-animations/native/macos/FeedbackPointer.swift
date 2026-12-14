import AppKit
import QuartzCore

enum PointerGesture: Sendable {
    case move
    case click(count: Int, hold: Int)
    case drag(to: CGPoint, milliseconds: Int)
}

/// One window's virtual pointer. Every animation is baked into Core Animation keyframes when its action
/// starts, so the animator does not tick while the compositor plays it.
@MainActor final class FeedbackPointer {
    /// Spans the panel; ripples and the tether stay in place under it while `cursor` travels.
    let layer = CALayer()
    private let effects = CALayer()
    private let cursor = CALayer()
    private let aura = CALayer()
    private var auraParts: [CALayer] = []
    private let halo = CAShapeLayer()
    private let body = CALayer()
    private let glyph = CALayer()
    private let glow = CAGradientLayer()
    private var reset: Task<Void, Never>?
    private var placed = false
    private var breathing = false
    private var lastScale: CGFloat = 0
    private weak var ribbon: CAShapeLayer?
    private var motion: (start: CFTimeInterval, samples: [PointerMotion.Sample])?
    private static let box = CGRect(x: -3, y: -3, width: 24, height: 24)
    /// The 40-unit artwork view box shown in 21 pt, with its (-3, -3) corner 1.5 pt up and left of the tip.
    private static let outline: CGPath = {
        let path = CGMutablePath()
        path.move(to: CGPoint(x: 1.833, y: 4.652))
        func curve(_ x: Double, _ y: Double, _ cx: Double, _ cy: Double) {
            path.addQuadCurve(to: CGPoint(x: x, y: y), control: CGPoint(x: cx, y: cy))
        }
        func line(_ x: Double, _ y: Double) { path.addLine(to: CGPoint(x: x, y: y)) }
        curve(4.652, 1.833, 0, 0)
        line(27.883, 10.984)
        curve(27.945, 15.167, 33, 13)
        line(21.941, 17.739)
        curve(17.739, 21.941, 19, 19)
        line(15.167, 27.945)
        curve(10.984, 27.883, 13, 33)
        path.closeSubpath()
        var user = CGAffineTransform(a: 0.525, b: 0, c: 0, d: 0.525, tx: 0.075, ty: 0.075)
        return path.copy(using: &user)!
    }()
    private static var images: [CGFloat: (rest: CGImage, bright: CGImage)] = [:]
    private static let auraImages = PointerMotion.aura.indices.map { layer in
        CGImage(
            width: PointerMotion.auraSize, height: PointerMotion.auraSize, bitsPerComponent: 8, bitsPerPixel: 32,
            bytesPerRow: PointerMotion.auraSize * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGBitmapInfo(
                rawValue: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue),
            provider: CGDataProvider(data: Data(PointerMotion.auraPixels(layer)) as CFData)!, decode: nil,
            shouldInterpolate: true, intent: .defaultIntent)
    }

    private static func color(_ red: Double, _ green: Double, _ blue: Double, _ alpha: Double = 1) -> CGColor {
        CGColor(srgbRed: min(1, red / 255), green: min(1, green / 255), blue: min(1, blue / 255), alpha: alpha)
    }
    private static func circle(_ radius: Double) -> CGPath {
        CGPath(ellipseIn: CGRect(x: -radius, y: -radius, width: 2 * radius, height: 2 * radius), transform: nil)
    }
    /// Unit point of the glow layer at `position` along the artwork's head (0) to tail (1) diagonal.
    private static func axis(_ position: Double) -> CGPoint {
        let unit = (0.075 + 13.65 * position - box.minX) / box.width
        return CGPoint(x: unit, y: unit)
    }
    /// Rotation by `angle` applied after the stretch by `axial` along the 45° mirror axis; the tip is fixed.
    static func tilt(angle: Double, axial: Double) -> CGAffineTransform {
        CGAffineTransform(rotationAngle: angle).rotated(by: .pi / 4).scaledBy(x: axial, y: 1).rotated(by: -.pi / 4)
    }

    init() {
        layer.isGeometryFlipped = true
        aura.position = CGPoint(x: 8.5, y: 9)
        aura.opacity = 0.415
        let offsets = [CGPoint.zero, CGPoint(x: 3.1, y: -0.5), CGPoint(x: -6, y: 4.34)]
        for (image, offset) in zip(Self.auraImages, offsets) {
            let part = CALayer()
            part.bounds.size = CGSize(width: PointerMotion.auraSize, height: PointerMotion.auraSize)
            part.position = offset
            part.contents = image
            aura.addSublayer(part)
            auraParts.append(part)
        }
        halo.path = Self.circle(10.5)
        halo.fillColor = Self.color(106, 163, 233, 0.08)
        halo.strokeColor = Self.color(78, 133, 211, 0.32)
        halo.lineWidth = 1.25
        halo.opacity = 0
        for part in [glyph, glow] {
            part.bounds = Self.box
            part.anchorPoint = CGPoint(x: -Self.box.minX / Self.box.width, y: -Self.box.minY / Self.box.height)
        }
        let mask = CAShapeLayer()
        mask.path = Self.outline
        glow.mask = mask
        glow.compositingFilter = "screenBlendMode"
        glow.opacity = 0
        glyph.addSublayer(glow)
        body.addSublayer(glyph)
        for part in [aura, halo, body] { cursor.addSublayer(part) }
        layer.addSublayer(effects)
        layer.addSublayer(cursor)
    }

    /// Span a window of `size`, whose top-left corner is the origin of every pointer coordinate, and render the
    /// artwork once per backing scale; subsequent moves transform its texture. AppKit resets the geometry flip of
    /// the root layer its view hosts, so this layer flips its own.
    func prepare(size: CGSize, scale: CGFloat) {
        layer.frame = CGRect(origin: .zero, size: size)
        guard scale != lastScale else { return }
        lastScale = scale
        if Self.images[scale] == nil, let rest = Self.artwork(scale: scale, brightness: 1),
            let bright = Self.artwork(scale: scale, brightness: 1.18)
        {
            Self.images[scale] = (rest, bright)
        }
        glyph.contents = Self.images[scale]?.rest
        glyph.contentsScale = scale
    }

    private static func artwork(scale: CGFloat, brightness: Double) -> CGImage? {
        let pixels = Int(ceil(box.width * scale))
        guard
            let context = CGContext(
                data: nil, width: pixels, height: pixels, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.scaleBy(x: scale, y: -scale)
        context.translateBy(x: -box.minX, y: -box.maxY)
        func tone(_ red: Double, _ green: Double, _ blue: Double) -> CGColor {
            color(red * brightness, green * brightness, blue * brightness)
        }
        // Shadow offsets ignore the context transform: 0.6 pt down is negative y in bitmap space.
        context.setShadow(offset: CGSize(width: 0, height: -0.6 * scale), blur: 1.5 * scale, color: color(5, 14, 35, 0.15))
        context.beginTransparencyLayer(auxiliaryInfo: nil)
        context.addPath(outline)
        context.setLineWidth(2.8 * 0.525)
        context.setStrokeColor(tone(240, 246, 255))
        context.strokePath()
        context.addPath(outline)
        context.clip()
        let colors = [tone(40, 85, 161), tone(57, 114, 203), tone(96, 150, 228)]
        if let gradient = CGGradient(colorsSpace: nil, colors: colors as CFArray, locations: [0, 0.6, 1]) {
            context.drawLinearGradient(
                gradient, start: CGPoint(x: 0.6, y: 0.6), end: CGPoint(x: 14.775, y: 17.4),
                options: [.drawsBeforeStartLocation, .drawsAfterEndLocation])
        }
        context.endTransparencyLayer()
        return context.makeImage()
    }

    /// Show or hide the pointer. The aura breathes only while it is shown and `animated`; hiding drops every
    /// running animation, ripple and tether.
    func show(_ shown: Bool, animated: Bool) {
        if !shown, !layer.isHidden { discard() }
        layer.isHidden = !shown
        guard breathing != (shown && animated) else { return }
        breathing = shown && animated
        let drifts: [(CALayer, String, Double, Double, Double)] = [
            (aura, "transform.scale", 0.965, 1.035, 2.73), (auraParts[1], "position.x", 2.17, 4.03, 5.71),
            (auraParts[2], "position.y", 3.41, 5.27, 5.42),
        ]
        for (part, keyPath, from, to, seconds) in drifts {
            guard breathing else {
                part.removeAnimation(forKey: "idle")
                continue
            }
            let drift = CABasicAnimation(keyPath: keyPath)
            drift.fromValue = from
            drift.toValue = to
            drift.duration = seconds
            drift.autoreverses = true
            drift.repeatCount = .infinity
            drift.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            // The drift is under two points over several seconds; let adaptive displays refresh slowly for it.
            drift.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 20)
            part.add(drift, forKey: "idle")
        }
    }

    private func discard() {
        if let reset {
            reset.cancel()
            self.reset = nil
            releasePress()
        }
        for part in [cursor, body, glyph, glow, halo] { part.removeAllAnimations() }
        aura.removeAnimation(forKey: "opacity")
        effects.sublayers = nil
        ribbon = nil
        motion = nil
    }

    private func play(_ part: CALayer, _ keyPath: String, _ values: [Any], at times: [Double], from begin: Double) {
        let animation = CAKeyframeAnimation(keyPath: keyPath)
        animation.beginTime = part.convertTime(begin, from: nil)
        animation.duration = max(times.last!, 0.001)
        animation.keyTimes = times.map { NSNumber(value: $0 / animation.duration) }
        animation.values = values
        part.add(animation, forKey: keyPath)
    }

    /// Travel in a straight line to `end` and return the seconds until the tip arrives; a `drag` slide lasts
    /// its requested milliseconds. The first placement and moves under half a point are immediate.
    func move(to end: CGPoint, drag milliseconds: Int? = nil) -> Double {
        if reset != nil { discard() }
        clearTether()
        let now = CACurrentMediaTime()
        let rest = PointerMotion.Sample(
            time: 0, x: cursor.position.x, y: cursor.position.y, angle: 0, spin: 0, axial: 1)
        let from = motion.map { PointerMotion.state($0.samples, at: now - $0.start) } ?? rest
        cursor.position = end
        cursor.removeAnimation(forKey: "position")
        glyph.removeAnimation(forKey: "transform")
        motion = nil
        defer { placed = true }
        let travel = PointerMotion.duration(distance: hypot(end.x - from.x, end.y - from.y), drag: milliseconds)
        guard placed, travel > 0 else { return 0 }
        let samples = PointerMotion.trajectory(
            from: (from.x, from.y), to: (end.x, end.y), duration: travel,
            state: (from.angle, from.spin, from.axial))
        motion = (now, samples)
        let frames = samples.indices.filter { $0.isMultiple(of: 2) || $0 == samples.count - 1 }.map { samples[$0] }
        let times = frames.map(\.time)
        play(cursor, "position", frames.map { NSValue(point: CGPoint(x: $0.x, y: $0.y)) }, at: times, from: now)
        play(
            glyph, "transform",
            frames.map {
                NSValue(caTransform3D: CATransform3DMakeAffineTransform(Self.tilt(angle: $0.angle, axial: $0.axial)))
            }, at: times, from: now)
        return travel
    }

    /// Press `count` taps, or one tap held for `hold` seconds, continuing from the scale on screen.
    func press(count: Int, hold: Double?) {
        let now = CACurrentMediaTime()
        let scale = (body.presentation() ?? body).value(forKeyPath: "transform.scale") as? Double ?? 1
        let track = PointerMotion.press(from: scale, count: count, hold: hold)
        halo.removeAllAnimations()
        glow.colors = [
            Self.color(156, 203, 255, 0), Self.color(184, 220, 255, 0.55), Self.color(230, 243, 255),
            Self.color(184, 220, 255, 0.55), Self.color(156, 203, 255, 0),
        ]
        glow.locations = [0, 0.29, 0.5, 0.71, 1]
        func run(_ part: CALayer, _ keyPath: String, _ values: [Any]) {
            play(part, keyPath, values, at: track.times, from: now)
        }
        run(body, "transform.scale", track.scale)
        run(body, "position", track.dip.map { NSValue(point: CGPoint(x: $0 / sqrt(2), y: $0 / sqrt(2))) })
        run(glow, "opacity", track.glow)
        run(glow, "startPoint", track.center.map { NSValue(point: Self.axis($0 - track.band)) })
        run(glow, "endPoint", track.center.map { NSValue(point: Self.axis($0 + track.band)) })
        guard hold != nil else { return }
        run(halo, "opacity", track.halo.map { $0 > 0 ? 1.0 : 0.0 })
        run(halo, "path", track.halo.map { Self.circle(max($0, 10.5 * 0.9)) })
    }

    /// Expand a ripple from the pointer's target; `size` scales its final 42 pt diameter.
    func ripple(size: Double) { ripple(at: cursor.position, size: size) }

    /// A nil `size` freezes the ripple at its reduced-motion radius for the 200 ms click frame.
    private func ripple(at point: CGPoint, size: Double?) {
        let host = CALayer()
        host.position = point
        host.opacity = 0
        let fill = CAGradientLayer()
        fill.type = .radial
        fill.startPoint = CGPoint(x: 0.5, y: 0.5)
        fill.endPoint = CGPoint(x: 1, y: 1)
        fill.colors = [Self.color(106, 163, 233, 0.068), Self.color(78, 133, 211, 0.036), Self.color(78, 133, 211, 0)]
        fill.locations = [0, 0.7, 1]
        let soft = CAShapeLayer()
        soft.strokeColor = Self.color(142, 191, 248, 0.112)
        soft.lineWidth = 3.4
        let ring = CAShapeLayer()
        ring.strokeColor = Self.color(78, 133, 211, 0.40)
        ring.lineWidth = 1.2
        for part in [soft, ring] {
            part.fillColor = nil
            part.path = Self.circle(15.5)
        }
        fill.bounds = Self.circle(15.5).boundingBox
        for part in [fill, soft, ring] { host.addSublayer(part) }
        guard let size else {
            host.opacity = 1
            effects.addSublayer(host)
            return
        }
        let now = CACurrentMediaTime()
        let seconds = 0.68
        CATransaction.begin()
        CATransaction.setCompletionBlock { host.removeFromSuperlayer() }
        effects.addSublayer(host)
        play(host, "opacity", [1, 1], at: [0, seconds], from: now)
        let times = (0...40).map { Double($0) / 40 * seconds }
        let frames = times.map { PointerMotion.ripple($0 / seconds, size: size) }
        play(fill, "bounds", frames.map { NSValue(rect: Self.circle($0.radius).boundingBox) }, at: times, from: now)
        play(fill, "opacity", frames.map(\.fill), at: times, from: now)
        for part in [soft, ring] {
            play(part, "path", frames.map { Self.circle($0.radius) }, at: times, from: now)
            play(part, "opacity", frames.map(\.fade), at: times, from: now)
        }
        CATransaction.commit()
    }

    private func line(from start: CGPoint, to end: CGPoint) -> CAShapeLayer {
        let shape = CAShapeLayer()
        let path = CGMutablePath()
        path.move(to: start)
        path.addLine(to: end)
        shape.path = path
        shape.lineWidth = 1.6
        shape.lineDashPattern = [5, 4]
        shape.strokeColor = Self.color(106, 163, 233, 0.95 * 0.72)
        shape.fillColor = nil
        return shape
    }

    /// Draw the dashed drag line from `start` in step with a slide of `duration` seconds to `end`, removing it
    /// when the slide finishes.
    func tether(from start: CGPoint, to end: CGPoint, duration: Double) {
        clearTether()
        guard duration > 0 else { return }
        let shape = line(from: start, to: end)
        let draw = CABasicAnimation(keyPath: "strokeEnd")
        draw.fromValue = 0
        draw.toValue = 1
        draw.duration = duration
        draw.timingFunction = CAMediaTimingFunction(controlPoints: 0.2, 0, 0.2, 1)
        CATransaction.begin()
        CATransaction.setCompletionBlock { shape.removeFromSuperlayer() }
        effects.addSublayer(shape)
        shape.add(draw, forKey: "drag")
        CATransaction.commit()
        ribbon = shape
    }
    func clearTether() {
        ribbon?.removeFromSuperlayer()
        ribbon = nil
    }

    /// Reduced motion: place the pointer without travel and replace whatever an earlier call still shows.
    /// `pressed` shows the static click frame at `point` for 200 ms; a drag then rests at `end` beside its
    /// static tether for 260 ms.
    func still(at point: CGPoint, pressed: Bool, to end: CGPoint? = nil) {
        discard()
        cursor.position = point
        placed = true
        guard pressed else { return }
        let dip = 0.85 / sqrt(2)
        body.transform = CATransform3DMakeScale(0.89, 0.89, 1)
        body.position = CGPoint(x: dip, y: dip)
        glyph.contents = Self.images[lastScale]?.bright
        glow.colors = [Self.color(230, 243, 255), Self.color(184, 220, 255, 0.85), Self.color(156, 203, 255, 0.55)]
        glow.locations = [0, 0.55, 1]
        glow.startPoint = Self.axis(0)
        glow.endPoint = Self.axis(1)
        glow.opacity = 0.36
        aura.opacity = 0.54
        ripple(at: point, size: nil)
        reset = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            self.releasePress()
            self.effects.sublayers = nil
            if let end {
                self.cursor.position = end
                self.showTrace(from: point, to: end)
            }
            CATransaction.commit()
            if end != nil {
                do { try await Task.sleep(for: .milliseconds(260)) } catch { return }
                guard !Task.isCancelled else { return }
                self.effects.sublayers = nil
            }
            self.reset = nil
        }
    }

    private func releasePress() {
        body.transform = CATransform3DIdentity
        body.position = .zero
        glyph.contents = Self.images[lastScale]?.rest
        glow.opacity = 0
        aura.opacity = 0.415
    }

    private func showTrace(from point: CGPoint, to end: CGPoint) {
        let shape = line(from: point, to: end)
        let dot = CAShapeLayer()
        dot.path = Self.circle(4)
        dot.position = point
        dot.fillColor = Self.color(78, 133, 211, 0.95)
        shape.addSublayer(dot)
        effects.addSublayer(shape)
    }
}
