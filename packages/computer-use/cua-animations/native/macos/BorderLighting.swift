import CoreGraphics
import Foundation
import Metal
import QuartzCore

/// One GPU surface of the border and how its layer shows it: `span` is the window rectangle the layer covers, in
/// pixels, and `center` is the unit rectangle of the surface that stretches when the layer is resized. Everything
/// outside `center` keeps its size, as `CALayer.contentsCenter` defines.
struct BorderSurface: Equatable, Sendable {
    let width: Int
    let height: Int
    let span: CGRect
    let center: CGRect
}

/// Compact 2D placement of a nine-slice tile inside one of at most two perimeter GPU surfaces.
struct BorderTilePlacement: Equatable, Sendable {
    let index: Int
    let region: CGRect
    let surface: Int
    let atlasX: Int
    let atlasY: Int
}

/// An empty center and up to eight device-aligned perimeter rectangles. Indices stay stable during resize.
struct BorderGrid: Equatable, Sendable {
    static let gutter = 2
    let size: CGSize
    let scale: CGFloat
    let radius: CGFloat
    /// Logical depth of the baked edge. The entrance pulse reaches twice as deep as the settled border.
    let band: CGFloat
    /// Whether every active owner keeping this border is paused (switches to Cool Mist Gray palette).
    let paused: Bool

    init(size: CGSize, scale: CGFloat, radius: CGFloat, band: CGFloat = 48, paused: Bool = false) {
        self.size = size
        self.scale = scale
        self.radius = max(0, min(radius, min(size.width, size.height) / 2))
        self.band = band
        self.paused = paused
    }

    func banded(_ band: CGFloat) -> BorderGrid {
        BorderGrid(size: size, scale: scale, radius: radius, band: band, paused: paused)
    }

    var narrow: Bool { min(size.width, size.height) < 2 * band }

    private func stops(_ span: CGFloat) -> [Int] {
        let pixels = max(0, Int((span * scale).rounded()))
        let cap = min(Int(ceil(max(band, radius + 32) * scale)), pixels / 2)
        return [0, cap, pixels - cap, pixels]
    }

    var regions: [CGRect] {
        let x = stops(size.width)
        let y = stops(size.height)
        return (0..<9).map { index in
            let col = index % 3
            let row = index / 3
            return CGRect(x: x[col], y: y[row], width: x[col + 1] - x[col], height: y[row + 1] - y[row])
        }
    }

    var visibleRegions: [(offset: Int, element: CGRect)] {
        regions.enumerated().filter { !$0.element.isEmpty && (narrow || $0.offset != 4) }
    }

    /// Lay out visible perimeter tiles into compact horizontal and vertical 2D bands without allocating the empty center.
    func placement() -> (surfaces: [BorderSurface], tiles: [BorderTilePlacement]) {
        let r = regions
        let whole = CGRect(x: 0, y: 0, width: r[8].maxX, height: r[8].maxY)
        // A dimension without a middle has caps that depend on its size, so it is redrawn and never stretched.
        let across = r[4].width > 0 ? (r[4].minX / whole.width, r[4].width / whole.width) : (0, 1)
        if narrow {
            let w = Int(r[8].maxX)
            let h = Int(r[8].maxY)
            guard w > 0, h > 0 else { return ([], []) }
            let tiles = (0..<9).compactMap { i -> BorderTilePlacement? in
                guard !r[i].isEmpty else { return nil }
                return BorderTilePlacement(
                    index: i, region: r[i], surface: 0, atlasX: Int(r[i].minX), atlasY: Int(r[i].minY))
            }
            let down = r[4].height > 0 ? (r[4].minY / whole.height, r[4].height / whole.height) : (0, 1)
            let center = CGRect(x: across.0, y: down.0, width: across.1, height: down.1)
            return ([BorderSurface(width: w, height: h, span: whole, center: center)], tiles)
        }
        let w = Int(r[8].maxX)
        let topH = Int(r[0].height)
        let botH = Int(r[6].height)
        let horizH = topH + botH + (topH > 0 && botH > 0 ? Self.gutter : 0)
        guard w > 0, horizH > 0 else { return ([], []) }
        // Between two strips only the gutter stretches. `center` runs between its texel centers, so the stretched
        // part samples no strip texel.
        let stretch = CGFloat(Self.gutter - 1)
        var surfaces = [
            BorderSurface(
                width: w, height: horizH, span: whole,
                center: CGRect(
                    x: across.0, y: (CGFloat(topH) + 0.5) / CGFloat(horizH), width: across.1,
                    height: stretch / CGFloat(horizH)))
        ]
        var tiles: [BorderTilePlacement] = []
        for i in [0, 1, 2] where !r[i].isEmpty {
            tiles.append(BorderTilePlacement(index: i, region: r[i], surface: 0, atlasX: Int(r[i].minX), atlasY: 0))
        }
        let botY = topH > 0 ? topH + Self.gutter : 0
        for i in [6, 7, 8] where !r[i].isEmpty {
            tiles.append(BorderTilePlacement(index: i, region: r[i], surface: 0, atlasX: Int(r[i].minX), atlasY: botY))
        }
        let leftW = Int(r[3].width)
        let rightW = Int(r[5].width)
        let midH = Int(r[3].height)
        let vertW = leftW + rightW + (leftW > 0 && rightW > 0 ? Self.gutter : 0)
        if vertW > 0, midH > 0 {
            surfaces.append(
                BorderSurface(
                    width: vertW, height: midH, span: CGRect(x: 0, y: r[3].minY, width: whole.width, height: r[3].height),
                    center: CGRect(
                        x: (CGFloat(leftW) + 0.5) / CGFloat(vertW), y: 0, width: stretch / CGFloat(vertW), height: 1)))
            if !r[3].isEmpty {
                tiles.append(BorderTilePlacement(index: 3, region: r[3], surface: 1, atlasX: 0, atlasY: 0))
            }
            let rightX = leftW > 0 ? leftW + Self.gutter : 0
            if !r[5].isEmpty {
                tiles.append(BorderTilePlacement(index: 5, region: r[5], surface: 1, atlasX: rightX, atlasY: 0))
            }
        }
        return (surfaces, tiles)
    }

    func frame(_ pixels: CGRect) -> CGRect {
        pixels.applying(CGAffineTransform(scaleX: 1 / scale, y: 1 / scale))
    }
}

/// The layers of one border, one per `BorderGrid.placement()` surface. Core Animation owns and recycles their
/// drawables, so a frame under composition is never the one being drawn.
struct BorderBands: @unchecked Sendable {
    let layers: [CAMetalLayer]

    init() {
        layers = (0..<2).map { _ in
            let layer = CAMetalLayer()
            layer.pixelFormat = BorderGPU.format
            layer.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
            layer.isOpaque = false
            // A frame reaches the screen in the transaction that also places its layers.
            layer.presentsWithTransaction = true
            layer.isHidden = true
            return layer
        }
    }
}

/// Drawables rendered for one border frame, one per surface. They reach the screen when presented.
struct BorderFrame: @unchecked Sendable {
    let drawables: [any CAMetalDrawable]
}

/// Loads the Metal pipeline once. Every border renders with it into the drawables of its own layers.
actor BorderLighting {
    /// Seconds the entrance lasts. `BorderColor.h` settles at the same time.
    static let entrance = 2.0
    /// Seconds a cobalt/gray palette transition lasts when animated.
    static let paletteTransition = 0.25
    static let shared = BorderLighting(
        resource: Bundle.main.executableURL?.deletingLastPathComponent().appendingPathComponent("WindowBorder.metal"))
    private let resource: URL?
    private var triedMetal = false
    private var gpu: BorderGPU?

    init(resource: URL?) { self.resource = resource }

    func load() -> BorderGPU? {
        if !triedMetal {
            triedMetal = true
            if let resource { gpu = try? BorderGPU(resource: resource) }
            if gpu == nil { fputs("CUA border: Metal lighting unavailable.\n", stderr) }
        }
        return gpu
    }

    func disable() {
        gpu = nil
        fputs("CUA border: Metal submission failed; disabling border lighting.\n", stderr)
    }
}

final class BorderGPU: @unchecked Sendable {
    static let format = MTLPixelFormat.bgra8Unorm
    let device: MTLDevice
    private let pipeline: MTLRenderPipelineState
    private let queue: MTLCommandQueue

    init?(resource: URL) throws {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else { return nil }
        self.device = device
        self.queue = queue
        let library = try device.makeLibrary(source: String(contentsOf: resource, encoding: .utf8), options: nil)
        let descriptor = MTLRenderPipelineDescriptor()
        descriptor.vertexFunction = library.makeFunction(name: "borderVertex")
        descriptor.fragmentFunction = library.makeFunction(name: "borderFragment")
        descriptor.colorAttachments[0].pixelFormat = Self.format
        pipeline = try device.makeRenderPipelineState(descriptor: descriptor)
    }

    func makeCommand(
        grid: BorderGrid, seconds: Double, blendRatio: Float, textures: [MTLTexture], tiles: [BorderTilePlacement]
    ) -> MTLCommandBuffer? {
        guard let command = queue.makeCommandBuffer() else { return nil }
        var window = SIMD4<Float>(
            Float(grid.size.width), Float(grid.size.height), Float(grid.radius), Float(grid.scale))
        var time = Float(seconds)
        var blend = blendRatio
        for (bandIndex, texture) in textures.enumerated() {
            let pass = MTLRenderPassDescriptor()
            pass.colorAttachments[0].texture = texture
            pass.colorAttachments[0].loadAction = .clear
            pass.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0)
            pass.colorAttachments[0].storeAction = .store
            guard let render = command.makeRenderCommandEncoder(descriptor: pass) else { return nil }
            render.setRenderPipelineState(pipeline)
            render.setVertexBytes(&window, length: 16, index: 1)
            render.setFragmentBytes(&window, length: 16, index: 1)
            render.setVertexBytes(&time, length: 4, index: 3)
            render.setFragmentBytes(&time, length: 4, index: 3)
            render.setFragmentBytes(&blend, length: 4, index: 4)
            for item in tiles where item.surface == bandIndex {
                let w = Int(item.region.width)
                let h = Int(item.region.height)
                var tileOrigin = SIMD2<UInt32>(UInt32(item.region.minX), UInt32(item.region.minY))
                var atlasOrigin = SIMD2<UInt32>(UInt32(item.atlasX), UInt32(item.atlasY))
                render.setFragmentBytes(&tileOrigin, length: 8, index: 0)
                render.setFragmentBytes(&atlasOrigin, length: 8, index: 2)
                render.setViewport(
                    MTLViewport(
                        originX: Double(item.atlasX), originY: Double(item.atlasY),
                        width: Double(w), height: Double(h), znear: 0, zfar: 1))
                render.setScissorRect(MTLScissorRect(x: item.atlasX, y: item.atlasY, width: w, height: h))
                render.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            }
            render.endEncoding()
        }
        return command
    }

    /// Draws `grid` into the next drawable of each band layer and returns once the GPU has finished them.
    func render(
        _ grid: BorderGrid, seconds: Double = BorderLighting.entrance, blendRatio: Float? = nil, bands: BorderBands
    ) async -> BorderFrame? {
        let layout = grid.placement()
        var drawables: [any CAMetalDrawable] = []
        for (band, surface) in zip(bands.layers, layout.surfaces) {
            if band.device !== device { band.device = device }
            let size = CGSize(width: surface.width, height: surface.height)
            if band.drawableSize != size { band.drawableSize = size }
            guard let drawable = band.nextDrawable() else { return nil }
            drawables.append(drawable)
        }
        guard !drawables.isEmpty else { return BorderFrame(drawables: []) }
        guard
            let command = makeCommand(
                grid: grid, seconds: seconds, blendRatio: blendRatio ?? (grid.paused ? 1 : 0),
                textures: drawables.map(\.texture), tiles: layout.tiles)
        else {
            return nil
        }
        let completed = await withCheckedContinuation { continuation in
            command.addCompletedHandler { buffer in
                continuation.resume(returning: buffer.status == .completed)
            }
            command.commit()
        }
        return completed ? BorderFrame(drawables: drawables) : nil
    }
}
