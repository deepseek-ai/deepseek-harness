import Foundation
import ScreenCaptureKit
import CoreMedia
import CoreVideo
import IOSurface
import Metal
import MetalPerformanceShaders

private struct ViewportMessage: Decodable {
    struct Viewport: Decodable {
        let version: UInt64
        let width: Int
        let height: Int
        let deviceScaleFactor: Double
        let visible: Bool
    }
    let type: String
    let requestId: String
    let viewport: Viewport
}

/// The worker owns every SDK call except poll. Frame callbacks use that same worker;
/// close runs only after capture/configuration callbacks settle and the poll thread joins.
final class CaptureSession: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    private let worker = DispatchQueue(label: "dsh.app-cast.capture")
    private let pollDone = DispatchGroup()
    private let selected: SelectedWindow
    private let frameRate: Double
    private let output: JSONOutput
    private let cast: String
    private let ended: (String, String?) -> Void
    private let device: MTLDevice
    private let overlayBounds: OverlayBounds?
    private let scaler: MPSImageBilinearScale
    private let metalQueue: MTLCommandQueue
    private var client: OpaquePointer?
    private var stream: SCStream?
    private let resizeSettleMs: UInt32
    private var settleTimer: DispatchSourceTimer?
    private var updating = false
    private var stopping = false
    private var closed = false
    private var terminal: (String, String?)?
    private var startReply: CheckedContinuation<Void, Error>?
    private var stopReplies: [CheckedContinuation<Void, Never>] = []
    private var pendingViewport: ViewportMessage?
    private var applied: ViewportMessage?
    private var latest: CMSampleBuffer?
    /// The newest complete frame, held until the next frame tick.
    private var due: CMSampleBuffer?
    private var tick: DispatchSourceTimer?
    private var writing = false
    /// The stream's configured output size: the preview's pixel size bounded by the window's native size.
    private var captureWidth = 0
    private var captureHeight = 0
    private var lastComplete: CMSampleBuffer?
    private var expectedWidth = 0
    private var expectedHeight = 0
    private var windowSize: CGSize
    private var reportedSize: CGSize
    private var pixelScale: Double
    private var needsResize = false
    private var revision: UInt64 = 0

    init(selected: SelectedWindow, resizeSettleMs: UInt32, frameRate: Double, cast: String, output: JSONOutput,
         ended: @escaping (String, String?) -> Void) throws {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue() else {
            throw HelperFailure(code: "native-error", message: "Metal is unavailable for window capture.")
        }
        self.resizeSettleMs = resizeSettleMs
        self.selected = selected
        self.frameRate = frameRate
        self.cast = cast
        self.output = output
        self.ended = ended
        self.overlayBounds = selected.isOverlay ? try OverlayBounds(device: device) : nil
        self.scaler = MPSImageBilinearScale(device: device)
        self.device = device
        self.metalQueue = queue
        self.reportedSize = selected.window.frame.size
        self.windowSize = selected.window.frame.size
        self.pixelScale = max(1, Double(selected.filter.pointPixelScale))
        super.init()
    }

    func start(tx: String, timeout: UInt32, cancellation: CancellationFlag) async throws {
        try await withCheckedThrowingContinuation { continuation in
            worker.async {
                self.startReply = continuation
                do {
                    try cancellation.check()
                    var options = dsh_frame_forwarding_connect_options()
                    options.timeout_ms = timeout
                    options.cancellation_context = Unmanaged.passUnretained(cancellation).toOpaque()
                    options.cancelled = { context in
                        guard let context else { return 1 }
                        return Unmanaged<CancellationFlag>.fromOpaque(context).takeUnretainedValue().cancelled ? 1 : 0
                    }
                    var error = [CChar](repeating: 0, count: Int(DSH_FRAME_FORWARDING_TEXT_CAPACITY))
                    self.client = tx.withCString { dsh_frame_forwarding_connect_with_options($0, &options, &error, error.count) }
                    guard self.client != nil else {
                        try cancellation.check()
                        let detail = String(cString: error)
                        throw HelperFailure(code: detail.hasPrefix("channel-busy") ? "busy" : "native-error",
                                            message: "Could not connect the frame-forwarding producer: " + detail)
                    }
                    try cancellation.check()
                    self.startPoll()
                    self.startReply?.resume()
                    self.startReply = nil
                } catch {
                    self.startReply?.resume(throwing: error)
                    self.startReply = nil
                    self.finish(reason: cancellation.cancelled ? "stopped" : "error", message: error.localizedDescription)
                }
            }
        }
    }

    func stop() async {
        await withCheckedContinuation { continuation in
            worker.async {
                if self.closed { continuation.resume(); return }
                self.stopReplies.append(continuation)
                self.finish(reason: "stopped")
            }
        }
    }

    /// WindowServer scales the window into frames of exactly this size. Flooring leaves the width and height each up
    /// to a pixel off the window's aspect ratio; stretching into the requested size instead of preserving the ratio
    /// keeps WindowServer from letterboxing a dark edge into the frame. The D3D11 path on Windows stretches the same way.
    private func configuration(width: Int, height: Int) -> SCStreamConfiguration {
        let configuration = SCStreamConfiguration()
        configuration.width = width
        configuration.height = height
        configuration.scalesToFit = true
        configuration.preservesAspectRatio = false
        configuration.ignoreShadowsSingleWindow = true
        if #available(macOS 14.2, *) { configuration.includeChildWindows = !selected.isOverlay }
        if selected.isOverlay {
            configuration.backgroundColor = CGColor.clear
            configuration.shouldBeOpaque = false
        }
        configuration.pixelFormat = kCVPixelFormatType_32BGRA
        configuration.minimumFrameInterval = CMTime(seconds: 1 / frameRate, preferredTimescale: 1_000_000_000)
        configuration.showsCursor = false
        configuration.queueDepth = 3
        configuration.capturesAudio = false
        return configuration
    }

    private func startPoll() {
        guard let client else { return }
        pollDone.enter()
        Thread.detachNewThread {
            defer { self.pollDone.leave() }
            while true {
                var event = dsh_frame_forwarding_event()
                let kind = dsh_frame_forwarding_poll(client, 1000, &event)
                let text = String(cString: dsh_app_cast_event_text(&event))
                if kind < 0 {
                    self.worker.async { self.finish(reason: "channel-closed", message: text.isEmpty ? nil : text) }
                    return
                }
                self.worker.sync {
                    if kind == 1 { self.receive(text) }
                    else if let sample = self.latest {
                        self.latest = nil
                        self.publish(sample)
                    }
                    // ScreenCaptureKit can stop delivering frames for a closed window without reporting an error, so
                    // the owner check runs while capturing as well as while hidden.
                    if !self.updating, !self.selected.available { self.finish(reason: "window-closed") }
                }
            }
        }
    }

    private func receive(_ text: String) {
        guard terminal == nil else { return }
        do {
            let message = try JSONDecoder().decode(ViewportMessage.self, from: Data(text.utf8))
            guard message.type == "viewport", message.viewport.version > 0,
                  message.viewport.version <= 9_007_199_254_740_991,
                  message.viewport.width >= 0, message.viewport.height >= 0,
                  message.viewport.width <= Int(UInt32.max), message.viewport.height <= Int(UInt32.max),
                  message.viewport.deviceScaleFactor.isFinite, message.viewport.deviceScaleFactor > 0,
                  !message.viewport.visible || (message.viewport.width > 0 && message.viewport.height > 0) else {
                reject(message, "Invalid viewport dimensions or version.")
                return
            }
            if let previous = pendingViewport { reject(previous, "Superseded viewport.") }
            latest = nil
            pendingViewport = message
            writing = false
            if message.viewport.visible { scheduleResize() }
            else { settleTimer?.cancel(); settleTimer = nil; applyNextViewport() }
        } catch {
            // Malformed control data cannot be acknowledged safely without its request identity.
            finish(reason: "error", message: "Invalid frame-forwarding viewport message.")
        }
    }

    private func scheduleResize() {
        settleTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: worker)
        settleTimer = timer
        timer.schedule(deadline: .now() + .milliseconds(Int(resizeSettleMs)))
        timer.setEventHandler {
            self.settleTimer = nil
            self.applyNextViewport()
        }
        timer.resume()
    }

    private func applyNextViewport() {
        guard terminal == nil, settleTimer == nil, !updating, let client else { return }
        guard let message = pendingViewport ?? (needsResize ? applied : nil) else { return }
        let acknowledge = pendingViewport != nil
        pendingViewport = nil
        needsResize = false
        writing = false
        updating = true
        latest = nil
        guard message.viewport.visible else {
            lastComplete = nil
            let trim = {
                guard dsh_frame_forwarding_trim(client) == 1 else {
                    self.updating = false
                    self.finish(reason: "channel-closed")
                    return
                }
                self.didConfigure(message, acknowledge: acknowledge)
            }
            guard let old = stream else { trim(); return }
            stream = nil
            old.stopCapture { error in
                self.worker.async {
                    do { try old.removeStreamOutput(self, type: .screen) }
                    catch { diagnostic(error.localizedDescription) }
                    if let error {
                        self.updating = false
                        self.finish(reason: "error", message: error.localizedDescription)
                    } else { trim() }
                }
            }
            return
        }
        guard selected.available else {
            updating = false
            finish(reason: "window-closed")
            return
        }
        let nativeWidth = max(1, windowSize.width * pixelScale)
        let nativeHeight = max(1, windowSize.height * pixelScale)
        let scale = min(1, Double(message.viewport.width) / nativeWidth, Double(message.viewport.height) / nativeHeight)
        let width = max(1, Int(floor(nativeWidth * scale)))
        let height = max(1, Int(floor(nativeHeight * scale)))
        expectedWidth = width
        expectedHeight = height
        if stream != nil, captureWidth == width, captureHeight == height {
            didConfigure(message, acknowledge: acknowledge)
            return
        }
        // The last complete frame keeps its size; Metal scales it when a static window sends no frame at the new size.
        captureWidth = width
        captureHeight = height
        diagnostic("capture \(width)x\(height)")
        let config = configuration(width: width, height: height)
        let configured: @Sendable (Error?) -> Void = { error in
            self.worker.async {
                if let error {
                    self.updating = false
                    self.streamFailed(error)
                } else { self.didConfigure(message, acknowledge: acknowledge) }
            }
        }
        if let stream {
            stream.updateConfiguration(config, completionHandler: configured)
        } else {
            do {
                let next = SCStream(filter: selected.filter, configuration: config, delegate: self)
                try next.addStreamOutput(self, type: .screen, sampleHandlerQueue: worker)
                stream = next
                next.startCapture(completionHandler: configured)
            } catch {
                updating = false
                streamFailed(error)
            }
        }
    }

    private func didConfigure(_ message: ViewportMessage, acknowledge: Bool) {
        updating = false
        if let terminal { finish(reason: terminal.0, message: terminal.1); return }
        if message.viewport.visible, reportedSize != windowSize {
            reportedSize = windowSize
            output.send(["event": "resized", "cast": cast, "width": windowSize.width, "height": windowSize.height])
        }
        applied = message
        if acknowledge { acknowledgeViewport(message) }
        writing = pendingViewport == nil && message.viewport.visible
        // A static window may not produce a new sample after a preview-only resize.
        if writing, let sample = lastComplete {
            due = nil
            publish(sample)
        }
        applyNextViewport()
    }

    private func sendControl(_ value: [String: Any]) {
        guard let client, terminal == nil else { return }
        do {
            let data = try JSONSerialization.data(withJSONObject: value)
            let text = String(decoding: data, as: UTF8.self)
            if text.withCString({ dsh_frame_forwarding_send(client, $0) }) != 1 { finish(reason: "channel-closed") }
        } catch { finish(reason: "error", message: "Could not encode frame-forwarding acknowledgement.") }
    }

    private func acknowledgeViewport(_ message: ViewportMessage) {
        sendControl(["type": "viewport-applied", "requestId": message.requestId, "version": message.viewport.version])
    }

    private func reject(_ message: ViewportMessage, _ error: String) {
        sendControl(["type": "viewport-rejected", "requestId": message.requestId, "version": message.viewport.version, "error": error])
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard self.stream === stream, terminal == nil, type == .screen, sampleBuffer.isValid,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let info = attachments.first, let status = info[.status] as? Int,
              status == SCFrameStatus.complete.rawValue else { return }
        updateWindowSize(info)
        lastComplete = sampleBuffer
        latest = nil
        due = sampleBuffer
        scheduleTick()
    }

    /// Frame ticks fall on multiples of the frame interval on the system-wide uptime clock, so every capture of one
    /// rate submits at the same instants and the receiver composites their frames together.
    private func scheduleTick() {
        guard tick == nil else { return }
        let interval = UInt64(1_000_000_000 / frameRate)
        let timer = DispatchSource.makeTimerSource(flags: .strict, queue: worker)
        tick = timer
        timer.schedule(deadline: DispatchTime(uptimeNanoseconds: (DispatchTime.now().uptimeNanoseconds / interval + 1) * interval),
                       leeway: .nanoseconds(0))
        timer.setEventHandler {
            self.tick = nil
            guard let sample = self.due else { return }
            self.due = nil
            self.publish(sample)
        }
        timer.resume()
    }

    private func publish(_ sampleBuffer: CMSampleBuffer) {
        latest = nil
        guard writing, !updating, let client, let applied,
              let buffer = sampleBuffer.imageBuffer,
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA else { return }
        // A frame of another size is one SCK delivered before an updateConfiguration completed, or the last complete
        // frame of an earlier configuration.
        let sourceWidth = CVPixelBufferGetWidth(buffer)
        let sourceHeight = CVPixelBufferGetHeight(buffer)
        guard sourceWidth > 0, sourceHeight > 0, let source = CVPixelBufferGetIOSurface(buffer)?.takeUnretainedValue() else { return }
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .bgra8Unorm, width: sourceWidth, height: sourceHeight, mipmapped: false)
        descriptor.storageMode = device.supportsFamily(.apple1) ? .shared : .managed
        descriptor.usage = .shaderRead
        guard let input = device.makeTexture(descriptor: descriptor, iosurface: source, plane: 0) else {
            finish(reason: "error", message: "Metal could not open the captured window frame.")
            return
        }
        // A stale overlay sample after resize keeps its own coordinates. The Client scales the tile with the video.
        var width = expectedWidth, height = expectedHeight
        var origin = MTLOrigin(x: 0, y: 0, z: 0)
        var crop = ""
        if let overlayBounds {
            guard let tile = overlayBounds.crop(input, queue: metalQueue) else {
                finish(reason: "error", message: "Metal could not locate the visible overlay.")
                return
            }
            width = Int(tile.width)
            height = Int(tile.height)
            origin = MTLOrigin(x: Int(tile.x), y: Int(tile.y), z: 0)
            crop = ",\"crop\":[\(tile.x),\(tile.y),\(sourceWidth),\(sourceHeight)]"
        }
        guard let surface = dsh_frame_forwarding_acquire(client, UInt32(width), UInt32(height)) else {
            latest = sampleBuffer
            return
        }
        guard let native = dsh_frame_forwarding_surface_native(surface) else {
            dsh_frame_forwarding_discard(client, surface)
            finish(reason: "error", message: "The frame-forwarding surface has no IOSurface.")
            return
        }
        let copied: Bool = autoreleasepool {
            let destination = Unmanaged<IOSurfaceRef>.fromOpaque(native).takeUnretainedValue()
            return copyFrame(input: input, origin: origin,
                             destination: destination, width: width, height: height)
        }
        guard copied else {
            // The GPU command has settled before the surface can return to the pool.
            dsh_frame_forwarding_discard(client, surface)
            finish(reason: "error", message: "Metal could not copy the captured window frame.")
            return
        }
        revision += 1
        guard revision <= 9_007_199_254_740_991 else {
            dsh_frame_forwarding_discard(client, surface)
            finish(reason: "error", message: "Window capture reached its frame identifier limit.")
            return
        }
        let metadata = "{\"requestId\":\"stream\",\"generation\":\(applied.viewport.version),\"revision\":\(revision)\(crop)}"
        if metadata.withCString({ dsh_frame_forwarding_submit_latest(client, surface, revision, $0) }) != 1 {
            dsh_frame_forwarding_discard(client, surface)
            finish(reason: "channel-closed")
        }
    }

    private func updateWindowSize(_ info: [SCStreamFrameInfo: Any]) {
        guard let rectValue = info[.screenRect] as? [String: Any],
              let rect = CGRect(dictionaryRepresentation: rectValue as CFDictionary), rect.width.isFinite, rect.height.isFinite,
              rect.width > 0, rect.height > 0 else { return }
        let scale = (info[.scaleFactor] as? NSNumber)?.doubleValue ?? pixelScale
        guard rect.size != windowSize || scale != pixelScale else { return }
        windowSize = rect.size
        pixelScale = max(1, scale)
        needsResize = true
        scheduleResize()
    }

    /// Copy a frame into the SDK surface: a blit at the capture size, a bilinear scale for a frame of another size.
    /// Imported textures and the command buffer die inside this call, before submit/discard.
    private func copyFrame(input: MTLTexture, origin: MTLOrigin, destination: IOSurfaceRef,
                           width: Int, height: Int) -> Bool {
        let target = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
        target.storageMode = device.supportsFamily(.apple1) ? .shared : .managed
        target.usage = [.shaderRead, .shaderWrite]
        guard let output = device.makeTexture(descriptor: target, iosurface: destination, plane: 0),
              let command = metalQueue.makeCommandBuffer() else { return false }
        if overlayBounds == nil && (width != input.width || height != input.height) {
            scaler.encode(commandBuffer: command, sourceTexture: input, destinationTexture: output)
        } else {
            guard let encoder = command.makeBlitCommandEncoder() else { return false }
            encoder.copy(from: input, sourceSlice: 0, sourceLevel: 0, sourceOrigin: origin,
                     sourceSize: MTLSize(width: width, height: height, depth: 1), to: output, destinationSlice: 0,
                     destinationLevel: 0, destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0))
            encoder.endEncoding()
        }
        if output.storageMode == .managed {
            // The receiver reads the IOSurface after this command buffer completes.
            guard let encoder = command.makeBlitCommandEncoder() else { return false }
            encoder.synchronize(resource: output)
            encoder.endEncoding()
        }
        command.commit()
        command.waitUntilCompleted()
        return command.status == .completed
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        worker.async {
            guard self.stream === stream else { return }
            self.streamFailed(error)
        }
    }

    private func streamFailed(_ error: Error) {
        let nsError = error as NSError
        let windows = CGWindowListCopyWindowInfo(.optionIncludingWindow, selected.window.windowID) as? [[String: Any]]
        let missing = windows?.isEmpty == true || (nsError.domain == SCStreamErrorDomain && (nsError.code == -3813 || nsError.code == -3815))
        finish(reason: missing ? "window-closed" : "error", message: error.localizedDescription)
    }

    private func finish(reason: String, message: String? = nil) {
        guard !closed else { return }
        if terminal == nil { terminal = (reason, message) }
        writing = false
        settleTimer?.cancel()
        settleTimer = nil
        tick?.cancel()
        tick = nil
        due = nil
        guard !updating, !stopping else { return }
        stopping = true
        if let stream {
            stream.stopCapture { error in
                self.worker.async {
                    if let error { diagnostic("Capture stop: " + error.localizedDescription) }
                    do { try stream.removeStreamOutput(self, type: .screen) }
                    catch { diagnostic("Capture output removal: " + error.localizedDescription) }
                    self.closeProducer()
                }
            }
        } else { closeProducer() }
    }

    private func closeProducer() {
        if let client {
            dsh_frame_forwarding_interrupt(client)
            pollDone.notify(queue: worker) {
                dsh_frame_forwarding_close(client)
                self.completeClose()
            }
            self.client = nil
            return
        }
        completeClose()
    }

    private func completeClose() {
        stream = nil
        closed = true
        let reason = terminal ?? ("error", "Window capture ended unexpectedly.")
        startReply?.resume(throwing: HelperFailure(code: "native-error", message: reason.1 ?? "Window capture ended before it started."))
        startReply = nil
        ended(reason.0, reason.1)
        for continuation in stopReplies { continuation.resume() }
        stopReplies.removeAll()
        latest = nil
    }
}
