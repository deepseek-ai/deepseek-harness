import QuartzCore

/// Geometry updates synchronously: each band layer stretches its latest drawable around fixed corners. The entrance
/// redraws every frame into `CAMetalLayer` drawables; afterwards only the world-space lighting is throttled.
@MainActor final class WindowBorder {
    let layer = CALayer()
    private var bands = BorderBands()
    private let lighting: @Sendable (BorderGrid, Double, Float, BorderBands) async -> BorderFrame?
    private var requested: BorderGrid?
    private(set) var installed: BorderGrid?
    private(set) var installedBlend: Float = 0
    /// The frame on screen. Holding it costs nothing: its drawables are in use until the next frame replaces them.
    private(set) var presented: BorderFrame?
    private var appeared: ContinuousClock.Instant?
    private var blendFrom: Float = 0
    private var blendTarget: Float = 0
    private var blendStarted: ContinuousClock.Instant?
    private var blendDuration = BorderLighting.paletteTransition
    private var inFlight = false
    private var unavailable = false
    private var nextPeriodic = ContinuousClock.now
    private var trailing = ContinuousClock.now
    private var scheduled: Task<Void, Never>?
    private var alarm: ContinuousClock.Instant?
    /// While set, the border draws no frame: `layout` still stretches the frame on screen to a new grid. Clearing
    /// it draws what the grid or an unfinished entrance still needs, without replaying the entrance.
    var frozen = false {
        didSet { if oldValue, !frozen { schedule() } }
    }

    init() {
        let renderer = Renderer()
        self.lighting = { grid, seconds, blendRatio, bands in
            await renderer.render(grid, seconds: seconds, blendRatio: blendRatio, bands: bands)
        }
        configureLayers()
    }

    init(lighting: @escaping @Sendable (BorderGrid, Double, Float, BorderBands) async -> BorderFrame?) {
        self.lighting = lighting
        configureLayers()
    }

    private func configureLayers() {
        layer.isGeometryFlipped = true
        layer.masksToBounds = true
        layer.isHidden = true
        for band in bands.layers { layer.addSublayer(band) }
    }

    /// Replaces the band layers with empty hidden ones, which frees the drawables of the old layers.
    private func discardBands() {
        presented = nil
        for band in bands.layers { band.removeFromSuperlayer() }
        bands = BorderBands()
        for band in bands.layers { layer.addSublayer(band) }
    }

    deinit { scheduled?.cancel() }

    private func currentBlend(at now: ContinuousClock.Instant) -> Float {
        guard let start = blendStarted else { return blendTarget }
        let elapsed = (now - start) / .seconds(1)
        if elapsed >= blendDuration { return blendTarget }
        let u = max(0, elapsed / blendDuration)
        let eased = u * u * (3 - 2 * u)
        return blendFrom + (blendTarget - blendFrom) * Float(eased)
    }

    /// `nil` hides the border, frees its drawables and ends a freeze. The next grid replays the entrance when
    /// `animated`.
    func layout(_ grid: BorderGrid?, animated: Bool) {
        guard let grid else {
            guard requested != nil else { return }
            requested = nil
            appeared = nil
            installed = nil
            installedBlend = 0
            blendFrom = 0
            blendTarget = 0
            blendStarted = nil
            frozen = false
            scheduled?.cancel()
            scheduled = nil
            alarm = nil
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            layer.isHidden = true
            discardBands()
            CATransaction.commit()
            return
        }
        if !animated, appeared != nil || blendStarted != nil {
            appeared = nil
            blendFrom = blendTarget
            blendStarted = nil
            nextPeriodic = .now
            if requested == grid {
                schedule()
                return
            }
        }
        guard requested != grid else { return }
        if requested == nil {
            layer.isHidden = false
            nextPeriodic = .now
            let initial: Float = grid.paused ? 1 : 0
            blendFrom = initial
            blendTarget = initial
            blendStarted = nil
            if animated && !unavailable {
                appeared = .now
                // Bands stay hidden until the first entrance frame is presented.
                installed = nil
            }
        } else if requested?.paused != grid.paused {
            let nextTarget: Float = grid.paused ? 1 : 0
            if animated && !unavailable {
                let now = ContinuousClock.now
                blendFrom = currentBlend(at: now)
                blendTarget = nextTarget
                blendDuration = max(0.01, BorderLighting.paletteTransition * Double(abs(blendTarget - blendFrom)))
                blendStarted = now
            } else {
                blendFrom = nextTarget
                blendTarget = nextTarget
                blendStarted = nil
            }
            // Start palette transitions immediately without waiting for resize throttling.
            nextPeriodic = .now
        }
        requested = grid
        trailing = .now.advanced(by: .milliseconds(45))
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.frame = CGRect(origin: .zero, size: grid.size)
        layer.cornerRadius = grid.radius
        place(grid)
        CATransaction.commit()
        schedule()
    }

    private func place(_ grid: BorderGrid) {
        // Bands keep the depth their drawables were rendered at, and corners fit only at their original physical cap size.
        let shown = grid.banded(installed?.band ?? grid.band)
        let surfaces = shown.placement().surfaces
        for (band, surface) in zip(bands.layers, surfaces) { band.frame = shown.frame(surface.span) }
        let fits =
            installed.map { source in
                source.radius == shown.radius && source.scale == shown.scale
                    && source.regions[0].size == shown.regions[0].size
                    && zip(source.regions, shown.regions).allSatisfy { !$0.isEmpty || $1.isEmpty }
            } ?? false
        let drawn = fits ? min(surfaces.count, presented?.drawables.count ?? 0) : 0
        for (i, band) in bands.layers.enumerated() { band.isHidden = i >= drawn }
    }

    private func schedule() {
        let animating = appeared != nil || blendStarted != nil
        guard !frozen, !unavailable, !inFlight, let grid = requested,
            animating || installed != grid || installedBlend != blendTarget
        else { return }
        let due = animating ? nextPeriodic : min(nextPeriodic, trailing)
        if due <= .now {
            scheduled?.cancel()
            scheduled = nil
            alarm = nil
            inFlight = true
            let now = ContinuousClock.now
            var seconds = BorderLighting.entrance
            if let appeared {
                let elapsed = (now - appeared) / .seconds(1)
                if elapsed < seconds { seconds = elapsed } else { self.appeared = nil }
            }
            var blend = blendTarget
            if let start = blendStarted {
                let elapsed = (now - start) / .seconds(1)
                if elapsed < blendDuration {
                    let u = max(0, elapsed / blendDuration)
                    let eased = u * u * (3 - 2 * u)
                    blend = blendFrom + (blendTarget - blendFrom) * Float(eased)
                } else {
                    self.blendStarted = nil
                    self.blendFrom = blendTarget
                }
            }
            let frame = appeared == nil ? grid : grid.banded(96)
            let stillAnimating = appeared != nil || blendStarted != nil
            nextPeriodic = now.advanced(by: stillAnimating ? .seconds(1) / 60 : .milliseconds(100))
            Task { [weak self, lighting, bands] in
                let rendered = await lighting(frame, seconds, blend, bands)
                self?.finish(rendered, source: frame, blend: blend)
            }
        } else if alarm != due {
            scheduled?.cancel()
            alarm = due
            scheduled = Task { [weak self] in
                do { try await Task.sleep(until: due, clock: .continuous) } catch { return }
                self?.alarm = nil
                self?.schedule()
            }
        }
    }

    private func finish(_ frame: BorderFrame?, source: BorderGrid, blend: Float) {
        inFlight = false
        guard let latest = requested else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        guard let frame else {
            unavailable = true
            appeared = nil
            blendStarted = nil
            installed = nil
            discardBands()
            CATransaction.commit()
            return
        }
        // A frame drawn for bands that a hide has since discarded is not on screen: draw the current bands instead.
        guard zip(frame.drawables, bands.layers).allSatisfy({ $0.layer === $1 }) else {
            CATransaction.commit()
            schedule()
            return
        }
        if latest == installed && installedBlend == blendTarget && (latest != source || blend != installedBlend) {
            CATransaction.commit()
            return
        }
        installed = source
        installedBlend = blend
        for (band, (surface, drawable)) in zip(bands.layers, zip(source.placement().surfaces, frame.drawables)) {
            band.contentsScale = source.scale
            band.contentsCenter = surface.center
            drawable.present()
        }
        presented = frame
        // A late completion updates only materials; it cannot roll back the latest frames.
        place(latest)
        CATransaction.commit()
        schedule()
        if appeared == nil, blendStarted == nil, installed == latest, installedBlend == blendTarget {
            Task { [weak self] in self?.trim() }
        }
    }

    /// Frees the drawables that earlier frames left in the layers' pools once the border has settled. A layer drops
    /// them when its drawable size changes after the frame that replaced them was committed; the presented frame
    /// stays on screen, and the next render sets the size it needs.
    private func trim() {
        guard !inFlight, appeared == nil, blendStarted == nil, let grid = requested,
            installed == grid, installedBlend == blendTarget
        else { return }
        for band in bands.layers { band.drawableSize = CGSize(width: 1, height: 1) }
    }
}

private actor Renderer {
    private var gpu: BorderGPU?
    private var failed = false

    func render(_ grid: BorderGrid, seconds: Double, blendRatio: Float, bands: BorderBands) async -> BorderFrame? {
        guard !failed else { return nil }
        if gpu == nil {
            gpu = await BorderLighting.shared.load()
            if gpu == nil {
                failed = true
                return nil
            }
        }
        if let frame = await gpu?.render(grid, seconds: seconds, blendRatio: blendRatio, bands: bands) { return frame }
        failed = true
        gpu = nil
        await BorderLighting.shared.disable()
        return nil
    }
}
