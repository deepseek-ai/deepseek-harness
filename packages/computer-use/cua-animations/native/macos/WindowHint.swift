import AppKit
import CoreGraphics
import QuartzCore

/// Standalone borderless diagonal-sheen cobalt pill floating above the bottom window rim.
/// Shows, hides, and fades together with the window border; its entrance is baked into Core Animation keyframes
/// aligned to `border_arrival(0)` in `BorderColor.h`, so the animator does not tick while the compositor plays it.
@MainActor final class WindowHint {
    let layer = CALayer()
    private let pill = CALayer()
    private let body = CALayer()
    private let gradient = CAGradientLayer()
    private let surge = CAGradientLayer()
    private let content = CALayer()
    private var shown = false
    private var lastFrame: CGRect = .zero
    private var lastScale: CGFloat = 0
    private var lastWidth: CGFloat = 0
    private var lastText = defaultMessage
    private nonisolated static let defaultMessage = "DeepSeek Harness is automating on this app"
    private nonisolated static let pillHeight: CGFloat = 26
    private nonisolated static let bottomGap: CGFloat = 14
    private nonisolated static let leadingPadding: CGFloat = 11
    private nonisolated static let trailingPadding: CGFloat = 13
    private nonisolated static let iconSize: CGFloat = 11
    private nonisolated static let iconGap: CGFloat = 6
    private nonisolated static let horizontalMargin: CGFloat = 24
    private nonisolated static let minimumPillWidth: CGFloat = 64
    /// Seconds until the border entrance strokes meet at the bottom center (`border_arrival(0)` in `BorderColor.h`).
    static let appearDelay = 0.36725
    /// Seconds the pill takes to rise and fade in after the strokes meet.
    static let emergeDuration = 0.44
    /// Seconds the internal cobalt surge sheen lasts, matching the border surge in `BorderColor.h`.
    static let surgeDuration = 0.70

    private static let font = NSFont.systemFont(ofSize: 12, weight: .medium)
    private static let pointerOutline: CGPath = {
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
        // Fit the (-2, -2, 36, 36) artwork viewBox into 11 x 11 pt.
        let scale = Double(iconSize) / 36.0
        var transform = CGAffineTransform(a: scale, b: 0, c: 0, d: scale, tx: 2.0 * scale, ty: 2.0 * scale)
        return path.copy(using: &transform)!
    }()

    private static let defaultTextWidth: CGFloat = measureTextWidth(defaultMessage)

    private static func measureTextWidth(_ text: String) -> CGFloat {
        let attributes: [NSAttributedString.Key: Any] = [.font: font]
        return ceil((text as NSString).size(withAttributes: attributes).width)
    }

    private static func color(_ red: Double, _ green: Double, _ blue: Double, _ alpha: Double = 1) -> CGColor {
        CGColor(srgbRed: min(1, red / 255), green: min(1, green / 255), blue: min(1, blue / 255), alpha: alpha)
    }

    private static func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
        let t = min(1, max(0, (x - edge0) / (edge1 - edge0)))
        return t * t * (3 - 2 * t)
    }

    /// Pill rectangle in top-left-origin window coordinates, or `nil` when the window is too small to fit the hint cleanly.
    nonisolated static func placement(in size: CGSize, radius: CGFloat, textWidth: CGFloat) -> CGRect? {
        guard WindowFeedback.canDraw(in: size) else { return nil }
        let clampedRadius = max(0, min(radius, min(size.width, size.height) / 2))
        let maxWidth = floor(size.width - 2 * clampedRadius - horizontalMargin)
        guard maxWidth >= minimumPillWidth, bottomGap + pillHeight < size.height else { return nil }
        let naturalWidth = ceil(leadingPadding + iconSize + iconGap + textWidth + trailingPadding)
        let width = min(naturalWidth, maxWidth)
        let x = round((size.width - width) / 2)
        let y = round(size.height - bottomGap - pillHeight)
        return CGRect(x: x, y: y, width: width, height: pillHeight)
    }

    init() {
        layer.isGeometryFlipped = true
        layer.masksToBounds = true
        layer.isHidden = true

        pill.shadowColor = Self.color(18, 46, 118, 1)
        pill.shadowOpacity = 0.28
        pill.shadowOffset = CGSize(width: 0, height: 4)
        pill.shadowRadius = 8

        body.cornerRadius = Self.pillHeight / 2
        body.cornerCurve = .circular
        body.masksToBounds = true
        body.borderWidth = 0

        // Option A: borderless diagonal sheen (112 deg) echoing BorderColor.h's mid -> base -> mid sweep.
        gradient.isGeometryFlipped = true
        gradient.colors = [
            Self.color(76, 142, 242, 0.88),
            Self.color(44, 106, 220, 0.91),
            Self.color(70, 136, 239, 0.88),
        ]
        gradient.locations = [0, 0.52, 1]
        gradient.startPoint = CGPoint(x: 0, y: 0.30)
        gradient.endPoint = CGPoint(x: 1, y: 0.70)

        surge.isGeometryFlipped = true
        surge.type = .radial
        surge.startPoint = CGPoint(x: 0.5, y: 1.0)
        surge.endPoint = CGPoint(x: 1.3, y: -0.3)
        surge.colors = [
            Self.color(196, 226, 255, 0.42),
            Self.color(107, 169, 250, 0.12),
            Self.color(107, 169, 250, 0),
        ]
        surge.locations = [0, 0.60, 0.86]
        surge.opacity = 0

        body.addSublayer(gradient)
        body.addSublayer(surge)
        body.addSublayer(content)
        pill.addSublayer(body)
        layer.addSublayer(pill)
    }

    /// Hides the hint and drops running entrance animations. The next non-nil layout replays the entrance when `animated`.
    func hide() {
        guard shown || !layer.isHidden else { return }
        shown = false
        lastFrame = .zero
        lastWidth = 0
        lastScale = 0
        lastText = Self.defaultMessage
        pill.removeAllAnimations()
        surge.removeAllAnimations()
        pill.opacity = 1
        pill.transform = CATransform3DIdentity
        surge.opacity = 0
        layer.isHidden = true
    }

    /// Place the pill in a window of `size`, playing the synchronized entrance when appearing with `animated` and `playEntrance`.
    func layout(
        size: CGSize, scale: CGFloat, radius: CGFloat, text: String? = nil, animated: Bool, playEntrance: Bool = true
    ) {
        let resolvedText = (text?.isEmpty == false) ? text! : Self.defaultMessage
        let textWidth = resolvedText == Self.defaultMessage ? Self.defaultTextWidth : Self.measureTextWidth(resolvedText)
        guard let frame = Self.placement(in: size, radius: radius, textWidth: textWidth) else {
            hide()
            return
        }
        let appearing = !shown
        shown = true
        layer.isHidden = false
        layer.frame = CGRect(origin: .zero, size: size)

        if frame != lastFrame {
            lastFrame = frame
            let bounds = CGRect(origin: .zero, size: frame.size)
            pill.bounds = bounds
            pill.position = CGPoint(x: frame.midX, y: frame.midY)
            pill.shadowPath = CGPath(roundedRect: bounds, cornerWidth: Self.pillHeight / 2,
                                     cornerHeight: Self.pillHeight / 2, transform: nil)
            body.frame = bounds
            gradient.frame = bounds
            surge.frame = bounds
            content.frame = bounds
        }

        if frame.width != lastWidth || scale != lastScale || resolvedText != lastText {
            lastWidth = frame.width
            lastScale = scale
            lastText = resolvedText
            content.contents = Self.renderContent(text: resolvedText, width: frame.width, scale: scale)
            content.contentsScale = scale
        }

        if !animated {
            pill.removeAllAnimations()
            surge.removeAllAnimations()
            pill.opacity = 1
            pill.transform = CATransform3DIdentity
            surge.opacity = 0
        } else if appearing && playEntrance {
            startEntrance()
        }
    }

    private func startEntrance() {
        pill.removeAllAnimations()
        surge.removeAllAnimations()
        pill.opacity = 1
        pill.transform = CATransform3DIdentity
        surge.opacity = 0

        let emergeTotal = Self.appearDelay + Self.emergeDuration
        let steps = 24
        var emergeTimes: [NSNumber] = [0]
        var opacities: [Double] = [0]
        var transforms: [NSValue] = [NSValue(caTransform3D: Self.entranceTransform(progress: 0))]
        for step in 0...steps {
            let u = Double(step) / Double(steps)
            let eased = 1 - pow(1 - u, 3)
            let time = (Self.appearDelay + u * Self.emergeDuration) / emergeTotal
            emergeTimes.append(NSNumber(value: time))
            opacities.append(eased)
            transforms.append(NSValue(caTransform3D: Self.entranceTransform(progress: eased)))
        }

        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.duration = emergeTotal
        fade.keyTimes = emergeTimes
        fade.values = opacities
        pill.add(fade, forKey: "entranceOpacity")

        let motion = CAKeyframeAnimation(keyPath: "transform")
        motion.duration = emergeTotal
        motion.keyTimes = emergeTimes
        motion.values = transforms
        pill.add(motion, forKey: "entranceTransform")

        let surgeTotal = Self.appearDelay + Self.surgeDuration
        var surgeTimes: [NSNumber] = [0]
        var surgeValues: [Double] = [0]
        let surgeSteps = 32
        for step in 0...surgeSteps {
            let age = Double(step) / Double(surgeSteps)
            let pulse = Self.smoothstep(0, 0.16, age) * (1 - Self.smoothstep(0.28, 1.0, age))
            let time = (Self.appearDelay + age * Self.surgeDuration) / surgeTotal
            surgeTimes.append(NSNumber(value: time))
            surgeValues.append(0.85 * pulse)
        }
        let pulseAnimation = CAKeyframeAnimation(keyPath: "opacity")
        pulseAnimation.duration = surgeTotal
        pulseAnimation.keyTimes = surgeTimes
        pulseAnimation.values = surgeValues
        surge.add(pulseAnimation, forKey: "entranceSurge")
    }

    private static func entranceTransform(progress: Double) -> CATransform3D {
        let offsetY = CGFloat((1 - progress) * 6)
        let scale = CGFloat(0.97 + 0.03 * progress)
        var transform = CATransform3DMakeTranslation(0, offsetY, 0)
        transform = CATransform3DScale(transform, scale, scale, 1)
        return transform
    }

    private static func renderContent(text: String, width: CGFloat, scale: CGFloat) -> CGImage? {
        let pixelsW = max(1, Int(ceil(width * scale)))
        let pixelsH = max(1, Int(ceil(pillHeight * scale)))
        guard
            let context = CGContext(
                data: nil, width: pixelsW, height: pixelsH, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }

        // Flip into top-left origin points to match the layer tree and pointer geometry.
        context.scaleBy(x: scale, y: -scale)
        context.translateBy(x: 0, y: -pillHeight)

        // Draw miniature pointer glyph on the left.
        let iconY = (pillHeight - iconSize) / 2
        context.saveGState()
        context.translateBy(x: leadingPadding, y: iconY)
        context.addPath(pointerOutline)
        context.setFillColor(color(240, 246, 255, 0.95))
        context.fillPath()
        context.restoreGState()

        // Draw white medium system label with subtle cobalt shadow and tail truncation.
        let textX = leadingPadding + iconSize + iconGap
        let availableTextWidth = max(0, width - textX - trailingPadding)
        if availableTextWidth > 0 {
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineBreakMode = .byTruncatingTail
            let attributes: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: NSColor.white,
                .paragraphStyle: paragraph,
            ]
            let measured = (text as NSString).size(withAttributes: attributes)
            let textRect = CGRect(
                x: textX,
                y: round((pillHeight - measured.height) / 2),
                width: availableTextWidth,
                height: ceil(measured.height))
            context.saveGState()
            // Shadow offsets ignore the context transform: 1 pt down is negative y in bitmap space.
            context.setShadow(
                offset: CGSize(width: 0, height: -1 * scale), blur: 2 * scale,
                color: color(20, 52, 128, 0.32))
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
            (text as NSString).draw(with: textRect, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
                                    attributes: attributes)
            NSGraphicsContext.restoreGraphicsState()
            context.restoreGState()
        }

        return context.makeImage()
    }
}
