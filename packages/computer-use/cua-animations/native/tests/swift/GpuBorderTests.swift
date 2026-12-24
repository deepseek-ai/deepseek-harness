import CoreGraphics
import Foundation
import Metal
import QuartzCore
import Testing

@testable import CuaAnimator

struct GpuBorderTests {
    private static var native: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    }

    private static func makeGPU() throws -> BorderGPU {
        let shaderDir = native.appendingPathComponent("window-border")
        let kernel = try String(contentsOf: shaderDir.appendingPathComponent("Border.metal"), encoding: .utf8)
        let header = try String(contentsOf: shaderDir.appendingPathComponent("BorderColor.h"), encoding: .utf8)
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("metal")
        try kernel.replacingOccurrences(of: "#include \"BorderColor.h\"", with: header).write(to: source, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: source) }
        return try #require(try BorderGPU(resource: source))
    }

    /// Bands whose drawables can be read back; production drawables are write-only for the GPU.
    private static func readable(_ bands: BorderBands = BorderBands()) -> BorderBands {
        for layer in bands.layers { layer.framebufferOnly = false }
        return bands
    }

    @Test(.enabled(if: MTLCreateSystemDefaultDevice() != nil))
    func metalMatchesReferencePixelsWithoutCPUReadback() async throws {
        let gpu = try Self.makeGPU()
        let bands = Self.readable()
        let env = ProcessInfo.processInfo.environment
        let csv = try String(contentsOf: Self.native.appendingPathComponent("tests/fixtures/window-border-pixels.csv"), encoding: .utf8)
        let rows = csv.split(separator: "\n").dropFirst().map { $0.split(separator: ",").map { Double($0)! } }
        for (_, samples) in Dictionary(grouping: rows, by: { Array($0[..<4]) + [$0[10]] }) {
            let spec = samples[0]
            let width = Int(spec[0])
            let height = Int(spec[1])
            let scale = spec[2]
            let seconds = spec[10]
            let settled = seconds >= BorderLighting.entrance
            let grid = BorderGrid(
                size: CGSize(width: spec[0] / scale, height: spec[1] / scale), scale: scale, radius: spec[3],
                band: settled ? 48 : 96)
            let frame = try #require(await gpu.render(grid, seconds: seconds, bands: bands))
            #expect(zip(frame.drawables, bands.layers).allSatisfy { $0.layer === $1 })
            let layout = grid.placement()
            #expect(frame.drawables.count == layout.surfaces.count)
            let surfaces = frame.drawables.map(copyRGBA)
            var bytes = [UInt8](repeating: 0, count: width * height * 4)
            for tile in layout.tiles {
                let rgba = surfaces[tile.surface]
                let stride = layout.surfaces[tile.surface].width * 4
                let length = Int(tile.region.width) * 4
                for y in 0..<Int(tile.region.height) {
                    let start = ((Int(tile.region.minY) + y) * width + Int(tile.region.minX)) * 4
                    let source = (tile.atlasY + y) * stride + tile.atlasX * 4
                    bytes.replaceSubrange(start..<start + length, with: rgba[source..<source + length])
                }
            }
            for row in samples {
                let dst = (Int(row[5]) * width + Int(row[4])) * 4
                for c in 0..<4 { #expect(abs(Int(bytes[dst + c]) - Int(row[6 + c])) <= 1) }
            }
            if let export = env["DSH_TEST_GPU_DUMP"] {
                let name = settled ? "\(width)x\(height).rgba" : "\(width)x\(height)@\(seconds).rgba"
                try Data(bytes).write(to: URL(fileURLWithPath: export).appendingPathComponent(name))
            }
        }
    }

    /// Waits until `condition` holds; the test fails when it does not hold `seconds` after the call.
    @MainActor static func eventually(within seconds: Int, sourceLocation: SourceLocation = #_sourceLocation,
                                      _ condition: @MainActor () async -> Bool) async throws {
        let deadline = ContinuousClock.now.advanced(by: .seconds(seconds))
        while !(await condition()) {
            try #require(ContinuousClock.now < deadline, sourceLocation: sourceLocation)
            try await Task.sleep(for: .milliseconds(2))
        }
    }

    /// A border laid out to `grid` whose first frame has started and is held until `engine.release()`.
    @MainActor private static func heldBorder(_ grid: BorderGrid) async throws -> (engine: HeldBake, border: WindowBorder) {
        let engine = try HeldBake(gpu: makeGPU())
        let border = WindowBorder { grid, _, _, bands in await engine.bake(grid, readable(bands)) }
        border.layout(grid, animated: false)
        try await eventually(within: 4) { await engine.started }
        return (engine, border)
    }

    @MainActor @Test(.enabled(if: MTLCreateSystemDefaultDevice() != nil))
    func staleCompletionCannotUndoReversedResize() async throws {
        let first = BorderGrid(size: CGSize(width: 600, height: 300), scale: 2, radius: 16)
        let last = BorderGrid(size: CGSize(width: 420, height: 300), scale: 2, radius: 16)
        let (engine, border) = try await Self.heldBorder(first)
        for width in [700, 610, 520, 420] {
            border.layout(BorderGrid(size: CGSize(width: width, height: 300), scale: 2, radius: 16), animated: false)
            #expect(border.layer.sublayers?[0].frame.maxX == CGFloat(width))
        }
        await engine.release()
        try await Self.eventually(within: 4) { border.installed == last }
        #expect(await engine.requests == [first, last])
        let shown = try #require(border.presented)
        #expect(zip(shown.drawables, try #require(border.layer.sublayers)).allSatisfy { $0.layer === $1 })
        let expected = try #require(await engine.gpu.render(last, bands: Self.readable()))
        #expect(shown.drawables.map(copyRGBA) == expected.drawables.map(copyRGBA))
    }

    @MainActor @Test(.enabled(if: MTLCreateSystemDefaultDevice() != nil))
    func frameForBandsDiscardedByAHideIsRedrawn() async throws {
        let grid = BorderGrid(size: CGSize(width: 600, height: 300), scale: 2, radius: 16)
        let (engine, border) = try await Self.heldBorder(grid)
        border.layout(nil, animated: false)
        border.layout(grid, animated: false)
        await engine.release()
        try await Self.eventually(within: 4) { border.installed == grid }
        #expect(await engine.requests == [grid, grid])
        let shown = try #require(border.presented)
        #expect(zip(shown.drawables, try #require(border.layer.sublayers)).allSatisfy { $0.layer === $1 })
    }

    @MainActor @Test func hidingAHiddenBorderKeepsItsBandLayers() throws {
        let border = WindowBorder { _, _, _, _ in nil }
        let bands = try #require(border.layer.sublayers)
        border.layout(nil, animated: false)
        #expect(zip(try #require(border.layer.sublayers), bands).allSatisfy { $0 === $1 })
    }

    private actor HeldBake {
        let gpu: BorderGPU
        var requests: [BorderGrid] = []
        var gate: CheckedContinuation<Void, Never>?
        var started: Bool { gate != nil }
        init(gpu: BorderGPU) { self.gpu = gpu }
        func bake(_ grid: BorderGrid, _ bands: BorderBands) async -> BorderFrame? {
            requests.append(grid)
            if requests.count == 1 { await withCheckedContinuation { gate = $0 } }
            return await gpu.render(grid, bands: bands)
        }
        func release() {
            gate?.resume()
            gate = nil
        }
    }

    @MainActor @Test func failedGPUDoesNotInstallOrScheduleReplacementPixels() async throws {
        let calls = Counter()
        let border = WindowBorder { _, _, _, _ in await calls.fail() }
        border.layout(BorderGrid(size: CGSize(width: 400, height: 200), scale: 1, radius: 8), animated: false)
        try await Self.eventually(within: 2) { await calls.value > 0 }
        border.layout(BorderGrid(size: CGSize(width: 420, height: 200), scale: 2, radius: 16), animated: false)
        try await Task.sleep(for: .milliseconds(140))
        #expect(await calls.value == 1)
        #expect(border.installed == nil)
        #expect(border.presented == nil)
        #expect(border.layer.sublayers!.allSatisfy { $0.isHidden })
    }

    private actor Counter {
        var value = 0
        func fail() -> BorderFrame? {
            value += 1
            return nil
        }
    }

    @MainActor @Test func entranceRedrawsEveryFrameUntilItSettles() async throws {
        let frames = Frames()
        let border = WindowBorder { grid, seconds, blend, _ in await frames.draw(grid, seconds, blend) }
        let grid = BorderGrid(size: CGSize(width: 400, height: 200), scale: 2, radius: 16)
        border.layout(grid, animated: true)
        #expect(!border.layer.isHidden)
        try await Self.eventually(within: 20) { border.installed == grid }
        let drawn = await frames.drawn
        let entrance = drawn.dropLast()
        #expect(!entrance.isEmpty)
        #expect(entrance.allSatisfy { $0.grid == grid.banded(96) && $0.seconds < BorderLighting.entrance })
        #expect(zip(entrance, entrance.dropFirst()).allSatisfy { $0.seconds < $1.seconds })
        #expect(drawn.last?.grid == grid)
        #expect(drawn.last?.seconds == BorderLighting.entrance)
        try await Task.sleep(for: .milliseconds(150))
        #expect(await frames.drawn.count == drawn.count)
    }

    @MainActor @Test func reappearingBorderReplaysTheEntrance() async throws {
        let frames = Frames()
        let border = WindowBorder { grid, seconds, blend, _ in await frames.draw(grid, seconds, blend) }
        let grid = BorderGrid(size: CGSize(width: 400, height: 200), scale: 2, radius: 16)
        border.layout(grid, animated: false)
        try await Self.eventually(within: 20) { border.installed == grid }
        #expect(await frames.drawn.map(\.seconds) == [BorderLighting.entrance])
        border.layout(nil, animated: true)
        #expect(border.layer.isHidden)
        border.layout(grid, animated: true)
        #expect(!border.layer.isHidden)
        #expect(border.installed == nil)
        #expect(border.layer.sublayers!.allSatisfy { $0.isHidden })
        try await Self.eventually(within: 20) { await frames.drawn.count >= 2 }
        let replay = await frames.drawn[1]
        #expect(replay.grid == grid.banded(96))
        #expect(replay.seconds < BorderLighting.entrance)
        border.layout(nil, animated: true)
    }

    @MainActor @Test func frozenBorderStretchesItsFrameAndResumesWithoutAnEntrance() async throws {
        let frames = Frames()
        let border = WindowBorder { grid, seconds, blend, _ in await frames.draw(grid, seconds, blend) }
        let grid = BorderGrid(size: CGSize(width: 400, height: 200), scale: 2, radius: 16)
        let wider = BorderGrid(size: CGSize(width: 520, height: 200), scale: 2, radius: 16)
        border.layout(grid, animated: true)
        try await Self.eventually(within: 20) { border.installed == grid }
        let settled = await frames.drawn.count
        border.frozen = true
        border.layout(wider, animated: true)
        #expect(border.layer.frame.width == 520)
        try await Task.sleep(for: .milliseconds(150))
        #expect(await frames.drawn.count == settled)
        #expect(border.installed == grid)
        border.frozen = false
        try await Self.eventually(within: 20) { border.installed == wider }
        let resumed = await frames.drawn.dropFirst(settled)
        #expect(resumed.map(\.grid) == [wider] && resumed.map(\.seconds) == [BorderLighting.entrance])
        border.layout(nil, animated: true)
    }

    @MainActor @Test func reducedMotionEndsAnActiveEntranceOnTheSameGrid() async throws {
        let frames = Frames()
        let border = WindowBorder { grid, seconds, blend, _ in await frames.draw(grid, seconds, blend) }
        let grid = BorderGrid(size: CGSize(width: 400, height: 200), scale: 2, radius: 16)
        border.layout(grid, animated: true)
        try await Self.eventually(within: 20) { await frames.drawn.count >= 1 }
        border.layout(grid, animated: false)
        try await Self.eventually(within: 20) { border.installed == grid }
        let drawn = await frames.drawn
        #expect(drawn.first?.grid == grid.banded(96))
        #expect(drawn.last?.grid == grid && drawn.last?.seconds == BorderLighting.entrance)
        try await Task.sleep(for: .milliseconds(150))
        #expect(await frames.drawn.count == drawn.count)
        border.layout(nil, animated: false)
    }

    @MainActor @Test func togglingPausedBlendsPaletteWithoutReplayingEntranceAndSnapsInStaticMode() async throws {
        let frames = Frames()
        let border = WindowBorder { grid, seconds, blend, _ in await frames.draw(grid, seconds, blend) }
        let running = BorderGrid(size: CGSize(width: 400, height: 200), scale: 2, radius: 16, paused: false)
        let paused = BorderGrid(size: CGSize(width: 400, height: 200), scale: 2, radius: 16, paused: true)
        #expect(paused.banded(96).paused)

        border.layout(running, animated: false)
        try await Self.eventually(within: 4) { border.installed == running && border.installedBlend == 0 }
        #expect(await frames.drawn.count == 1)

        // Switching to paused while animated smoothly blends from 0 to 1 over ~250 ms without replaying the entrance.
        border.layout(paused, animated: true)
        try await Self.eventually(within: 4) { border.installed == paused && border.installedBlend == 1 }
        let afterPause = await frames.drawn
        let toPaused = afterPause.dropFirst(1)
        #expect(toPaused.count >= 2)
        #expect(toPaused.allSatisfy { $0.grid == paused && $0.seconds == BorderLighting.entrance })
        #expect(zip(toPaused, toPaused.dropFirst()).allSatisfy { $0.blend <= $1.blend })
        #expect(toPaused.first!.blend < 1 && toPaused.last!.blend == 1)

        // Switching back to running while animated smoothly blends from 1 back to 0.
        let countBeforeResume = afterPause.count
        border.layout(running, animated: true)
        try await Self.eventually(within: 4) { border.installed == running && border.installedBlend == 0 }
        let afterResume = await frames.drawn
        let toRunning = afterResume.dropFirst(countBeforeResume)
        #expect(toRunning.count >= 2)
        #expect(toRunning.allSatisfy { $0.grid == running && $0.seconds == BorderLighting.entrance })
        #expect(zip(toRunning, toRunning.dropFirst()).allSatisfy { $0.blend >= $1.blend })
        #expect(toRunning.first!.blend > 0 && toRunning.last!.blend == 0)

        // In static (reduced-motion) mode, toggling paused snaps immediately in one frame.
        let countBeforeStatic = afterResume.count
        border.layout(paused, animated: false)
        try await Self.eventually(within: 4) { border.installed == paused && border.installedBlend == 1 }
        let afterStatic = await frames.drawn
        #expect(afterStatic.count == countBeforeStatic + 1)
        #expect(afterStatic.last?.blend == 1)
        border.layout(nil, animated: false)
    }

    @Test(.enabled(if: MTLCreateSystemDefaultDevice() != nil))
    func pausedBorderBlendsBetweenCobaltAndNeutralCoolMistGrayWithSameAlpha() async throws {
        let gpu = try Self.makeGPU()
        let grid = BorderGrid(size: CGSize(width: 400, height: 200), scale: 1, radius: 16, paused: false)
        let runningFrame = try #require(await gpu.render(grid, seconds: BorderLighting.entrance, blendRatio: 0, bands: Self.readable()))
        let midpointFrame = try #require(await gpu.render(grid, seconds: BorderLighting.entrance, blendRatio: 0.5, bands: Self.readable()))
        let pausedFrame = try #require(await gpu.render(grid, seconds: BorderLighting.entrance, blendRatio: 1, bands: Self.readable()))
        let runBytes = copyRGBA(runningFrame.drawables[0])
        let midBytes = copyRGBA(midpointFrame.drawables[0])
        let pauseBytes = copyRGBA(pausedFrame.drawables[0])
        // Inspect the brightest opaque/near-opaque pixel along the border band.
        var best = -1
        var bestAlpha: UInt8 = 0
        for i in stride(from: 0, to: runBytes.count, by: 4) where runBytes[i + 3] > bestAlpha {
            bestAlpha = runBytes[i + 3]
            best = i
        }
        try #require(best >= 0 && bestAlpha > 128)
        let runChroma = Int(runBytes[best + 2]) - Int(runBytes[best])
        let midChroma = Int(midBytes[best + 2]) - Int(midBytes[best])
        let pauseChroma = Int(pauseBytes[best + 2]) - Int(pauseBytes[best])
        #expect(runChroma > 80)
        #expect(pauseChroma >= 0 && pauseChroma <= 20)
        #expect(midChroma > pauseChroma + 20 && midChroma < runChroma - 20)
        #expect(abs(Int(runBytes[best + 3]) - Int(pauseBytes[best + 3])) <= 1)
        #expect(abs(Int(runBytes[best + 3]) - Int(midBytes[best + 3])) <= 1)
    }

    private actor Frames {
        var drawn: [(grid: BorderGrid, seconds: Double, blend: Float)] = []
        func draw(_ grid: BorderGrid, _ seconds: Double, _ blend: Float) -> BorderFrame {
            drawn.append((grid, seconds, blend))
            return BorderFrame(drawables: [])
        }
    }
}
