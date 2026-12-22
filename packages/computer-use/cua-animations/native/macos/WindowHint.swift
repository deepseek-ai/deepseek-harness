import AppKit
import CoreGraphics
import QuartzCore

/// Standalone borderless diagonal-sheen pill floating above the bottom window rim (cobalt while automating,
/// cool mist gray while paused). Driven by `HintPresence` (the running pill hides after 10 s while the border remains;
/// the paused pill stays until resumed or the border leaves); its entrance is baked into Core Animation keyframes aligned
/// to `border_arrival(0)` in `BorderColor.h`, so the animator does not tick while the compositor plays it.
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
    nonisolated static let fullMinWidth: CGFloat = 360
    nonisolated static let shortMinWidth: CGFloat = 220

    /// Everything the last layout applied; a layout that matches it changes nothing.
    private struct Presentation: Equatable {
        let frame: CGRect
        let scale: CGFloat
        let text: String
        let textHeight: CGFloat
        let variant: Variant
        let paused: Bool
    }

    let layer = CALayer()
    private(set) var isPaused = false
    private(set) var variant: Variant = .full
    private let pill = CALayer()
    private let body = CALayer()
    private let gradient = CAGradientLayer()
    private let surge = CAGradientLayer()
    private let icon = CAShapeLayer()
    private let label = CATextLayer()
    private var shown = false
    private var presented: Presentation?
    private var pendingPalette: Presentation?
    private var paletteSwapTask: Task<Void, Never>?
    private var measuredText: String?
    private var measuredSize: CGSize = .zero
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
    /// Seconds the running/paused palette crossfade lasts, matching `BorderLighting.paletteTransition`.
    static let paletteTransition = BorderLighting.paletteTransition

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

    private func textSize(for text: String) -> CGSize {
        if measuredText == text { return measuredSize }
        let measured = (text as NSString).size(withAttributes: [.font: Self.font])
        let rounded = CGSize(width: ceil(measured.width), height: ceil(measured.height))
        measuredText = text
        measuredSize = rounded
        return rounded
    }

    private static func color(_ red: Double, _ green: Double, _ blue: Double, _ alpha: Double = 1) -> CGColor {
        CGColor(srgbRed: min(1, red / 255), green: min(1, green / 255), blue: min(1, blue / 255), alpha: alpha)
    }

    private static func smoothstep(_ edge0: Double, _ edge1: Double, _ x: Double) -> Double {
        let t = min(1, max(0, (x - edge0) / (edge1 - edge0)))
        return t * t * (3 - 2 * t)
    }

    /// Maximum pill width for a window of `size` and corner `radius`, excluding the side margins.
    private nonisolated static func availableWidth(in size: CGSize, radius: CGFloat) -> CGFloat {
        let clampedRadius = max(0, min(radius, min(size.width, size.height) / 2))
        return floor(size.width - 2 * clampedRadius - horizontalMargin)
    }

    /// Chooses the pill variant for a window of `size` and corner `radius`, falling back to `.iconOnly` when narrow.
    nonisolated static func variant(in size: CGSize, radius: CGFloat) -> Variant {
        guard availableWidth(in: size, radius: radius) >= minimumPillWidth else { return .iconOnly }
        if size.width >= fullMinWidth { return .full }
        if size.width >= shortMinWidth { return .short }
        return .iconOnly
    }

    /// Pill rectangle in top-left-origin window coordinates, or `nil` only when the window is below `WindowFeedback.canDraw`.
    nonisolated static func placement(in size: CGSize, radius: CGFloat, textWidth: CGFloat) -> CGRect? {
        guard WindowFeedback.canDraw(in: size) else { return nil }
        let width: CGFloat
        switch variant(in: size, radius: radius) {
        case .iconOnly:
            width = pillHeight
        case .short, .full:
            let naturalWidth = ceil(leadingPadding + iconSize + iconGap + textWidth + trailingPadding)
            width = min(naturalWidth, availableWidth(in: size, radius: radius))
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

        label.isWrapped = false
        label.truncationMode = .end
        label.alignmentMode = .left
        label.allowsFontSubpixelQuantization = true
        label.font = Self.font
        label.fontSize = Self.font.pointSize
        label.foregroundColor = Self.color(255, 255, 255, 1)
        label.shadowOffset = CGSize(width: 0, height: 1)
        label.shadowRadius = 1.5

        applyPalette(paused: false)

        body.addSublayer(gradient)
        body.addSublayer(surge)
        body.addSublayer(icon)
        body.addSublayer(label)
        pill.addSublayer(body)
        layer.addSublayer(pill)
    }

    /// Hides the hint and drops running entrance animations. The next non-nil layout replays the entrance when `animated`.
    func hide() {
        cancelPaletteSwap()
        guard shown || !layer.isHidden else { return }
        shown = false
        isPaused = false
        variant = .full
        presented = nil
        label.string = nil
        label.isHidden = true
        pill.removeAllAnimations()
        body.removeAllAnimations()
        surge.removeAllAnimations()
        pill.opacity = 1
        pill.transform = CATransform3DIdentity
        surge.opacity = 0
        layer.isHidden = true
    }

    private func cancelPaletteSwap() {
        paletteSwapTask?.cancel()
        paletteSwapTask = nil
        pendingPalette = nil
    }

    private func applyPalette(paused: Bool) {
        if paused {
            // Borderless 112 deg cool mist gray diagonal sheen for the paused state.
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
            icon.path = Self.pauseOutline
            icon.fillColor = Self.color(255, 255, 255, 0.96)
            label.shadowColor = Self.color(22, 26, 34, 1)
            label.shadowOpacity = 0.34
        } else {
            // Borderless 112 deg cobalt diagonal sheen echoing BorderColor.h's mid -> base -> mid sweep.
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
            icon.path = Self.pointerOutline
            icon.fillColor = Self.color(246, 249, 255, 0.96)
            label.shadowColor = Self.color(20, 52, 128, 1)
            label.shadowOpacity = 0.32
        }
    }

    /// Place the pill in a window of `size`, playing the synchronized entrance when appearing with `animated` and `playEntrance`.
    func layout(
        size: CGSize, scale: CGFloat, radius: CGFloat, text: String? = nil, shortText: String? = nil,
        paused: Bool = false, animated: Bool, playEntrance: Bool = true
    ) {
        let chosen = Self.variant(in: size, radius: radius)
        let resolvedText: String
        let measured: CGSize
        switch chosen {
        case .full:
            resolvedText = text ?? ""
            measured = textSize(for: resolvedText)
        case .short:
            resolvedText = shortText ?? ""
            measured = textSize(for: resolvedText)
        case .iconOnly:
            resolvedText = ""
            measured = .zero
        }
        guard let frame = Self.placement(in: size, radius: radius, textWidth: measured.width) else {
            hide()
            return
        }
        let appearing = !shown
        shown = true
        isPaused = paused
        variant = chosen
        let next = Presentation(
            frame: frame, scale: scale, text: resolvedText, textHeight: measured.height, variant: chosen,
            paused: paused)

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.isHidden = false
        layer.frame = CGRect(origin: .zero, size: size)
        CATransaction.commit()

        if !animated {
            cancelPaletteSwap()
            if next != presented { applyPresentation(next) }
            pill.removeAllAnimations()
            body.removeAllAnimations()
            surge.removeAllAnimations()
            pill.opacity = 1
            pill.transform = CATransform3DIdentity
            surge.opacity = 0
            return
        }

        if appearing {
            cancelPaletteSwap()
            applyPresentation(next)
            if playEntrance { startEntrance() }
            return
        }

        if pendingPalette != nil {
            if next.paused == presented?.paused {
                // Toggled back before fade-out finished: cancel the swap and fade back in.
                cancelPaletteSwap()
                if next != presented { applyPresentation(next) }
                fadePill(to: 1, duration: Self.paletteTransition / 2, timing: .easeOut)
            } else {
                pendingPalette = next
                if let current = presented {
                    CATransaction.begin()
                    CATransaction.setDisableActions(true)
                    let x = round((size.width - current.frame.width) / 2)
                    pill.position = CGPoint(x: x + current.frame.width / 2, y: next.frame.midY)
                    CATransaction.commit()
                }
            }
            return
        }

        if presented?.paused != paused {
            startPaletteTransition(to: next)
        } else if next != presented {
            applyPresentation(next)
        }
    }

    private func applyPresentation(_ next: Presentation) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if presented?.paused != next.paused {
            applyPalette(paused: next.paused)
        }
        if presented?.frame != next.frame {
            let bounds = CGRect(origin: .zero, size: next.frame.size)
            pill.bounds = bounds
            pill.position = CGPoint(x: next.frame.midX, y: next.frame.midY)
            pill.shadowPath = CGPath(roundedRect: bounds, cornerWidth: Self.pillHeight / 2,
                                     cornerHeight: Self.pillHeight / 2, transform: nil)
            body.frame = bounds
            gradient.frame = bounds
            surge.frame = bounds
        }
        if presented?.scale != next.scale {
            icon.contentsScale = next.scale
            label.contentsScale = next.scale
        }
        let iconBox = next.paused ? Self.pauseIconSize : Self.iconSize
        let iconX: CGFloat
        if next.variant == .iconOnly {
            iconX = (next.frame.width - iconBox) / 2 + (next.paused ? 0 : Self.pointerIconOnlyOffsetX)
        } else if next.paused {
            iconX = Self.leadingPadding + (Self.iconSize - Self.pauseIconSize) / 2
        } else {
            iconX = Self.leadingPadding
        }
        let iconY = (Self.pillHeight - iconBox) / 2 + (next.paused ? 0 : Self.pointerOffsetY)
        icon.frame = CGRect(x: iconX, y: iconY, width: iconBox, height: iconBox)

        if next.variant == .iconOnly {
            label.isHidden = true
            label.string = nil
        } else {
            let textX = Self.leadingPadding + Self.iconSize + Self.iconGap
            let availableTextWidth = max(0, next.frame.width - textX - Self.trailingPadding)
            label.isHidden = availableTextWidth <= 0
            let textOffsetY: CGFloat = Self.containsCjk(next.text) ? 0 : Self.latinTextOffsetY
            label.frame = CGRect(
                x: textX,
                y: (Self.pillHeight - next.textHeight) / 2 + textOffsetY,
                width: availableTextWidth,
                height: next.textHeight)
            if next.text != presented?.text {
                label.string = next.text
            }
        }
        presented = next
        CATransaction.commit()
    }

    private func fadePill(to targetOpacity: Float, duration: Double, timing: CAMediaTimingFunctionName) {
        let currentOpacity = pill.presentation()?.opacity ?? pill.opacity
        pill.removeAnimation(forKey: "entranceOpacity")
        pill.removeAnimation(forKey: "paletteFade")
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        pill.opacity = targetOpacity
        CATransaction.commit()
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = currentOpacity
        fade.toValue = targetOpacity
        fade.duration = duration
        fade.timingFunction = CAMediaTimingFunction(name: timing)
        pill.add(fade, forKey: "paletteFade")
    }

    private func startPaletteTransition(to next: Presentation) {
        cancelPaletteSwap()
        pendingPalette = next
        let half = Self.paletteTransition / 2
        fadePill(to: 0, duration: half, timing: .easeIn)
        paletteSwapTask = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .seconds(half)) } catch { return }
            guard let self, !Task.isCancelled, let target = self.pendingPalette else { return }
            self.pendingPalette = nil
            self.paletteSwapTask = nil
            self.applyPresentation(target)
            self.fadePill(to: 1, duration: half, timing: .easeOut)
        }
    }

    private static let emergeTotal = appearDelay + emergeDuration
    private static let surgeTotal = appearDelay + surgeDuration
    private static let emergeKeyTimes: [NSNumber] = {
        var times: [NSNumber] = [0]
        for step in 0...24 {
            let u = Double(step) / 24
            times.append(NSNumber(value: (appearDelay + u * emergeDuration) / emergeTotal))
        }
        return times
    }()
    private static let emergeOpacities: [Double] = {
        var values: [Double] = [0]
        for step in 0...24 {
            let u = Double(step) / 24
            values.append(1 - pow(1 - u, 3))
        }
        return values
    }()
    private static let emergeTransforms: [NSValue] = {
        var values: [NSValue] = [NSValue(caTransform3D: entranceTransform(progress: 0))]
        for eased in emergeOpacities {
            values.append(NSValue(caTransform3D: entranceTransform(progress: eased)))
        }
        return values
    }()
    private static let surgeKeyTimes: [NSNumber] = {
        var times: [NSNumber] = [0]
        for step in 0...32 {
            let age = Double(step) / 32
            times.append(NSNumber(value: (appearDelay + age * surgeDuration) / surgeTotal))
        }
        return times
    }()
    private static let surgeValues: [Double] = {
        var values: [Double] = [0]
        for step in 0...32 {
            let age = Double(step) / 32
            values.append(0.85 * smoothstep(0, 0.16, age) * (1 - smoothstep(0.28, 1.0, age)))
        }
        return values
    }()

    private func startEntrance() {
        pill.removeAllAnimations()
        surge.removeAllAnimations()
        pill.opacity = 1
        pill.transform = CATransform3DIdentity
        surge.opacity = 0

        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.duration = Self.emergeTotal
        fade.keyTimes = Self.emergeKeyTimes
        fade.values = Self.emergeOpacities
        pill.add(fade, forKey: "entranceOpacity")

        let motion = CAKeyframeAnimation(keyPath: "transform")
        motion.duration = Self.emergeTotal
        motion.keyTimes = Self.emergeKeyTimes
        motion.values = Self.emergeTransforms
        pill.add(motion, forKey: "entranceTransform")

        let pulseAnimation = CAKeyframeAnimation(keyPath: "opacity")
        pulseAnimation.duration = Self.surgeTotal
        pulseAnimation.keyTimes = Self.surgeKeyTimes
        pulseAnimation.values = Self.surgeValues
        surge.add(pulseAnimation, forKey: "entranceSurge")
    }

    private static func entranceTransform(progress: Double) -> CATransform3D {
        let offsetY = CGFloat((1 - progress) * 6)
        let scale = CGFloat(0.97 + 0.03 * progress)
        var transform = CATransform3DMakeTranslation(0, offsetY, 0)
        transform = CATransform3DScale(transform, scale, scale, 1)
        return transform
    }
}
