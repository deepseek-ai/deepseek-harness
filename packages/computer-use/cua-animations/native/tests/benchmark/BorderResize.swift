import AppKit
import ImageIO
import Metal
import QuartzCore
import UniformTypeIdentifiers

actor Recorder {
    let gpu: BorderGPU
    var count = 0
    init(url: URL) throws { gpu = try BorderGPU(resource: url)! }
    /// Draws into `bands` after making their drawables readable, which the previews and the final comparison need.
    func bake(
        _ g: BorderGrid, _ seconds: Double = BorderLighting.entrance, _ bands: BorderBands = BorderBands()
    ) async -> BorderFrame {
        count += 1
        for layer in bands.layers where layer.framebufferOnly { layer.framebufferOnly = false }
        return await gpu.render(g, seconds: seconds, bands: bands)!
    }
}

func image(_ bytes: [UInt8], width: Int, height: Int) -> CGImage {
    CGImage(
        width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
        provider: CGDataProvider(data: Data(bytes) as CFData)!, decode: nil, shouldInterpolate: true,
        intent: .defaultIntent)!
}

@main struct Preview {
    @MainActor static func main() async throws {
        let base = URL(fileURLWithPath: CommandLine.arguments[2])
        let engine = try Recorder(url: URL(fileURLWithPath: CommandLine.arguments[1]))
        let glow = WindowBorder { await engine.bake($0, $1, $2) }
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let window = NSWindow(
            contentRect: CGRect(x: 180, y: 230, width: 640, height: 360), styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.backgroundColor = .white
        let view = window.contentView!
        view.wantsLayer = true
        view.layer!.addSublayer(glow.layer)
        window.orderFrontRegardless()
        let scale = window.backingScaleFactor
        let geometry = { (w: Int) in BorderGrid(size: CGSize(width: w, height: 360), scale: scale, radius: 16) }
        func settle(_ grid: BorderGrid) async throws {
            let timeout = ContinuousClock.now.advanced(by: .seconds(5))
            while glow.installed != grid {
                guard ContinuousClock.now < timeout else { throw CocoaError(.coderValueNotFound) }
                try await Task.sleep(for: .milliseconds(1))
            }
        }
        // Draw each band's frame on screen the way Core Animation stretches it about `contentsCenter`.
        func snapshot(_ width: Int) -> CGImage {
            let canvas = CGContext(
                data: nil, width: 760, height: 400, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            canvas.setFillColor(CGColor(gray: 0.85, alpha: 1))
            canvas.fill(CGRect(x: 0, y: 0, width: 760, height: 400))
            let box = CGRect(x: 20, y: 20, width: width, height: 360)
            canvas.addPath(CGPath(roundedRect: box, cornerWidth: 16, cornerHeight: 16, transform: nil))
            canvas.setFillColor(CGColor(gray: 0.98, alpha: 1))
            canvas.fillPath()
            for (band, drawable) in zip(glow.layer.sublayers!, glow.presented?.drawables ?? []) where !band.isHidden {
                let w = CGFloat(drawable.texture.width)
                let h = CGFloat(drawable.texture.height)
                let whole = image(copyRGBA(drawable), width: Int(w), height: Int(h))
                let f = band.frame
                let c = band.contentsCenter
                let s = band.contentsScale
                // The fixed parts end on whole pixels; a center between two texel centers covers both texels.
                let sx = [0, floor(c.minX * w + 0.01), ceil(c.maxX * w - 0.01), w]
                let sy = [0, floor(c.minY * h + 0.01), ceil(c.maxY * h - 0.01), h]
                let dx = [f.minX, f.minX + sx[1] / s, f.maxX - (w - sx[2]) / s, f.maxX]
                let dy = [f.minY, f.minY + sy[1] / s, f.maxY - (h - sy[2]) / s, f.maxY]
                for row in 0..<3 {
                    for col in 0..<3 {
                        let source = CGRect(x: sx[col], y: sy[row], width: sx[col + 1] - sx[col], height: sy[row + 1] - sy[row])
                        guard !source.isEmpty, let part = whole.cropping(to: source) else { continue }
                        canvas.draw(
                            part,
                            in: CGRect(
                                x: 20 + dx[col], y: 380 - dy[row + 1], width: dx[col + 1] - dx[col], height: dy[row + 1] - dy[row]))
                    }
                }
            }
            return canvas.makeImage()!
        }
        func gif(_ name: String, frames: Int) -> CGImageDestination {
            let dest = CGImageDestinationCreateWithURL(
                base.appendingPathComponent(name) as CFURL, UTType.gif.identifier as CFString, frames, nil)!
            CGImageDestinationSetProperties(dest, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
            return dest
        }
        func add(_ image: CGImage, to dest: CGImageDestination, delay: Double) {
            CGImageDestinationAddImage(
                dest, image, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: delay]] as CFDictionary)
        }
        let first = geometry(640)
        // The entrance plays in real time: 25 samples per second, then the settled border holds.
        let entrance = gif("entrance.gif", frames: 55)
        let appeared = ContinuousClock.now
        glow.layout(first, animated: true)
        for i in 1...55 {
            try await Task.sleep(until: appeared.advanced(by: .seconds(Double(i) / 25)), clock: .continuous)
            add(snapshot(640), to: entrance, delay: i == 55 ? 1.5 : 0.04)
        }
        try await settle(first)
        precondition(CGImageDestinationFinalize(entrance))
        let entranceFrames = await engine.count - 1
        let before = await engine.count
        let start = ContinuousClock.now
        var maxCornerError = 0.0
        for i in 1...180 {
            try await Task.sleep(until: start.advanced(by: .seconds(Double(i) / 60)), clock: .continuous)
            let width = 640 + abs(i % 80 - 40) * 3
            window.setContentSize(CGSize(width: width, height: 360))
            glow.layout(geometry(width), animated: false)
            maxCornerError = max(maxCornerError, abs(glow.layer.sublayers![0].frame.maxX - Double(width)))
        }
        let final = geometry(683)
        let released = CACurrentMediaTime()
        glow.layout(final, animated: false)
        try await settle(final)
        let latency = (CACurrentMediaTime() - released) * 1000
        let after = await engine.count
        let exact = await engine.bake(final)
        precondition(glow.presented!.drawables.map(copyRGBA) == exact.drawables.map(copyRGBA))
        print(
            "entranceFrames=\(entranceFrames) events=180 duration=3s bakeCountIncludingFinal=\(after-before) maxCornerErrorPt=\(maxCornerError) settleMs=\(latency) finalTiles=byte-exact"
        )
        // The resize preview plays back slower than it was captured.
        let frames = 42
        let dest = gif("resize.gif", frames: frames)
        for i in 0..<frames {
            let width = 500 + abs(20 - i) * 10
            let g = geometry(width)
            glow.layout(g, animated: false)
            try await Task.sleep(for: .milliseconds(i == frames - 1 ? 120 : 17))
            add(snapshot(width), to: dest, delay: 0.065)
        }
        precondition(CGImageDestinationFinalize(dest))
        window.close()
    }
}
