import AppKit
import CoreGraphics
import QuartzCore

/// Standalone borderless diagonal-sheen pill floating above the bottom window rim (cobalt while automating,
/// cool mist gray while paused). Shows, hides, and fades together with the window border; its entrance is baked into
/// Core Animation keyframes aligned to `border_arrival(0)` in `BorderColor.h`, so the animator does not tick while the compositor plays it.
@MainActor final class WindowHint {
    enum Variant: Equatable {
        case full
        case short
        case iconOnly
    }

    struct State: Equatable {
        let text: String?
        let shortText: String?
        let paused: Bool
        static let automating = State(text: nil, shortText: nil, paused: false)
    }

    /// Fixed logical-width breakpoints shared across all locales (sized with margin for the widest baseline locale).
    nonisolated static let fullMinWidth: CGFloat = 480
    nonisolated static let shortMinWidth: CGFloat = 220

    let layer = CALayer()
    private(set) var isPaused = false
    private(set) var variant: Variant = .full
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
    private var lastPaused: Bool?
    private var lastVariant: Variant?
    private nonisolated static let defaultMessage = "DeepSeek Harness is automating on this app"
    private nonisolated static let defaultShortMessage = "Automating"
    private nonisolated static let defaultPausedShortMessage = "Paused"
    private nonisolated static let pillHeight: CGFloat = 26
    private nonisolated static let bottomGap: CGFloat = 14
    private nonisolated static let leadingPadding: CGFloat = 11
    private nonisolated static let trailingPadding: CGFloat = 13
    private nonisolated static let iconSize: CGFloat = 11
    private nonisolated static let pauseIconSize: CGFloat = 10.5
    private nonisolated static let pointerOffsetY: CGFloat = 0.5
    private nonisolated static let pointerIconOnlyOffsetX: CGFloat = 0.5
    private nonisolated static let latinTextOffsetY: CGFloat = -0.5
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
        // Fit the tight (0.4, 0.4, 30.8, 30.8) ink bounds into 11 x 11 pt to remove dead top/left slack.
        let scale = Double(iconSize) / 30.8
        var transform = CGAffineTransform(a: scale, b: 0, c: 0, d: scale, tx: -0.4 * scale, ty: -0.4 * scale)
        return path.copy(using: &transform)!
    }()

    private static let pauseOutline: CGPath = {
        let path = CGMutablePath()
        let scale = Double(pauseIconSize) / 12.0
        path.addRoundedRect(
            in: CGRect(x: 2.2 * scale, y: 1.8 * scale, width: 2.7 * scale, height: 8.4 * scale),
            cornerWidth: 1.05 * scale, cornerHeight: 1.05 * scale)
        path.addRoundedRect(
            in: CGRect(x: 7.1 * scale, y: 1.8 * scale, width: 2.7 * scale, height: 8.4 * scale),
            cornerWidth: 1.05 * scale, cornerHeight: 1.05 * scale)
        return path
    }()

    private static func containsCjk(_ text: String) -> Bool {
        text.unicodeScalars.contains { scalar in
            let v = scalar.value
            return (0x3000...0x9FFF).contains(v) || (0xF900...0xFAFF).contains(v) || (0xFF00...0xFFEF).contains(v)
        }
    }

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

    /// Chooses the pill variant for a window of `size` and corner `radius`, falling back to `.iconOnly` when narrow.
    nonisolated static func variant(in size: CGSize, radius: CGFloat) -> Variant {
        let clampedRadius = max(0, min(radius, min(size.width, size.height) / 2))
        let maxWidth = floor(size.width - 2 * clampedRadius - horizontalMargin)
        guard maxWidth >= minimumPillWidth else { return .iconOnly }
        if size.width >= fullMinWidth { return .full }
        if size.width >= shortMinWidth { return .short }
        return .iconOnly
    }

    /// Pill rectangle in top-left-origin window coordinates, or `nil` only when the window is below `WindowFeedback.canDraw`.
    nonisolated static func placement(in size: CGSize, radius: CGFloat, textWidth: CGFloat) -> CGRect? {
        guard WindowFeedback.canDraw(in: size) else { return nil }
        let chosen = variant(in: size, radius: radius)
        let width: CGFloat
        switch chosen {
        case .iconOnly:
            width = pillHeight
        case .short, .full:
            let clampedRadius = max(0, min(radius, min(size.width, size.height) / 2))
            let maxWidth = floor(size.width - 2 * clampedRadius - horizontalMargin)
            let naturalWidth = ceil(leadingPadding + iconSize + iconGap + textWidth + trailingPadding)
            width = min(naturalWidth, maxWidth)
        }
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

        gradient.isGeometryFlipped = true
        gradient.locations = [0, 0.52, 1]
        gradient.startPoint = CGPoint(x: 0, y: 0.30)
        gradient.endPoint = CGPoint(x: 1, y: 0.70)

        surge.isGeometryFlipped = true
        surge.type = .radial
        surge.startPoint = CGPoint(x: 0.5, y: 1.0)
        surge.endPoint = CGPoint(x: 1.3, y: -0.3)
        surge.locations = [0, 0.60, 0.86]
        surge.opacity = 0

        applyPalette(paused: false)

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
        isPaused = false
        variant = .full
        lastFrame = .zero
        lastWidth = 0
        lastScale = 0
        lastText = Self.defaultMessage
        lastPaused = nil
        lastVariant = nil
        pill.removeAllAnimations()
        surge.removeAllAnimations()
        pill.opacity = 1
        pill.transform = CATransform3DIdentity
        surge.opacity = 0
        layer.isHidden = true
    }

    private func applyPalette(paused: Bool) {
        if paused {
            // H · Cool Mist Gray: borderless 112 deg diagonal sheen for the paused state.
            pill.shadowColor = Self.color(24, 30, 38, 1)
            pill.shadowOpacity = 0.26
            gradient.colors = [
                Self.color(122, 128, 138, 0.90),
                Self.color(96, 102, 112, 0.93),
                Self.color(116, 122, 132, 0.90),
            ]
            surge.colors = [
                Self.color(232, 238, 246, 0.36),
                Self.color(164, 172, 184, 0.12),
                Self.color(164, 172, 184, 0),
            ]
        } else {
            // Option A: borderless diagonal sheen (112 deg) echoing BorderColor.h's mid -> base -> mid sweep.
            pill.shadowColor = Self.color(18, 46, 118, 1)
            pill.shadowOpacity = 0.28
            gradient.colors = [
                Self.color(76, 142, 242, 0.88),
                Self.color(44, 106, 220, 0.91),
                Self.color(70, 136, 239, 0.88),
            ]
            surge.colors = [
                Self.color(196, 226, 255, 0.42),
                Self.color(107, 169, 250, 0.12),
                Self.color(107, 169, 250, 0),
            ]
        }
    }

    /// Place the pill in a window of `size`, playing the synchronized entrance when appearing with `animated` and `playEntrance`.
    func layout(
        size: CGSize, scale: CGFloat, radius: CGFloat, text: String? = nil, shortText: String? = nil,
        paused: Bool = false, animated: Bool, playEntrance: Bool = true
    ) {
        let chosen = Self.variant(in: size, radius: radius)
        let resolvedText: String
        let textWidth: CGFloat
        switch chosen {
        case .full:
            resolvedText = (text?.isEmpty == false) ? text! : Self.defaultMessage
            textWidth = resolvedText == Self.defaultMessage ? Self.defaultTextWidth : Self.measureTextWidth(resolvedText)
        case .short:
            let fallback = paused ? Self.defaultPausedShortMessage : Self.defaultShortMessage
            resolvedText = (shortText?.isEmpty == false) ? shortText! : fallback
            textWidth = Self.measureTextWidth(resolvedText)
        case .iconOnly:
            resolvedText = ""
            textWidth = 0
        }
        guard let frame = Self.placement(in: size, radius: radius, textWidth: textWidth) else {
            hide()
            return
        }
        let appearing = !shown
        shown = true
        isPaused = paused
        variant = chosen
        layer.isHidden = false
        layer.frame = CGRect(origin: .zero, size: size)

        if lastPaused != paused {
            applyPalette(paused: paused)
        }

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

        if frame.width != lastWidth || scale != lastScale || resolvedText != lastText || lastPaused != paused || lastVariant != chosen {
            lastWidth = frame.width
            lastScale = scale
            lastText = resolvedText
            lastPaused = paused
            lastVariant = chosen
            content.contents = Self.renderContent(text: resolvedText, paused: paused, variant: chosen, width: frame.width, scale: scale)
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

    private static func renderContent(text: String, paused: Bool, variant: Variant, width: CGFloat, scale: CGFloat) -> CGImage? {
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

        // Draw pause glyph when paused or optically centered miniature pointer glyph while automating.
        context.saveGState()
        if paused {
            let iconX = variant == .iconOnly
                ? (width - pauseIconSize) / 2
                : leadingPadding + (iconSize - pauseIconSize) / 2
            let iconY = (pillHeight - pauseIconSize) / 2
            context.translateBy(x: iconX, y: iconY)
            context.addPath(pauseOutline)
            context.setFillColor(color(255, 255, 255, 0.96))
            context.fillPath()
        } else {
            let iconX = variant == .iconOnly
                ? (width - iconSize) / 2 + pointerIconOnlyOffsetX
                : leadingPadding
            let iconY = (pillHeight - iconSize) / 2 + pointerOffsetY
            context.translateBy(x: iconX, y: iconY)
            context.addPath(pointerOutline)
            context.setFillColor(color(246, 249, 255, 0.96))
            context.fillPath()
        }
        context.restoreGState()

        // Draw white medium system label with subtle shadow, optical vertical centering, and tail truncation.
        let textX = leadingPadding + iconSize + iconGap
        let availableTextWidth = max(0, width - textX - trailingPadding)
        if variant != .iconOnly, availableTextWidth > 0 {
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineBreakMode = .byTruncatingTail
            let attributes: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: NSColor.white,
                .paragraphStyle: paragraph,
            ]
            let measured = (text as NSString).size(withAttributes: attributes)
            let textOffsetY: CGFloat = containsCjk(text) ? 0 : latinTextOffsetY
            let textRect = CGRect(
                x: textX,
                y: (pillHeight - measured.height) / 2 + textOffsetY,
                width: availableTextWidth,
                height: ceil(measured.height))
            context.saveGState()
            // Shadow offsets ignore the context transform: 1 pt down is negative y in bitmap space.
            let shadow = paused ? color(22, 26, 34, 0.34) : color(20, 52, 128, 0.32)
            context.setShadow(
                offset: CGSize(width: 0, height: -1 * scale), blur: 2 * scale,
                color: shadow)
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
