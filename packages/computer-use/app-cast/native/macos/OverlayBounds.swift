import Metal

/// Reads four edge distances back from Metal. The captured pixels stay on the GPU.
final class OverlayBounds {
    private let pipeline: MTLComputePipelineState
    private let edges: MTLBuffer

    init(device: MTLDevice) throws {
        let library = try device.makeLibrary(source: """
            #include <metal_stdlib>
            using namespace metal;
            kernel void bounds(texture2d<float, access::read> image [[texture(0)]],
                               device atomic_uint *edges [[buffer(0)]], uint2 p [[thread_position_in_grid]]) {
                uint2 size(image.get_width(), image.get_height());
                if (any(p >= size) || image.read(p).a == 0) return;
                atomic_fetch_max_explicit(edges, size.x - p.x, memory_order_relaxed);
                atomic_fetch_max_explicit(edges + 1, size.y - p.y, memory_order_relaxed);
                atomic_fetch_max_explicit(edges + 2, p.x + 1, memory_order_relaxed);
                atomic_fetch_max_explicit(edges + 3, p.y + 1, memory_order_relaxed);
            }
            """, options: nil)
        guard let function = library.makeFunction(name: "bounds"),
              let buffer = device.makeBuffer(length: 16, options: .storageModeShared) else {
            throw HelperFailure(code: "native-error", message: "Metal could not initialize overlay cropping.")
        }
        pipeline = try device.makeComputePipelineState(function: function)
        edges = buffer
    }

    /// The capture worker serializes calls and waits for the command before reusing the buffer.
    func crop(_ image: MTLTexture, queue: MTLCommandQueue) -> OverlayCrop? {
        guard let command = queue.makeCommandBuffer(), let encoder = command.makeComputeCommandEncoder() else { return nil }
        memset(edges.contents(), 0, edges.length)
        encoder.setComputePipelineState(pipeline)
        encoder.setTexture(image, index: 0)
        encoder.setBuffer(edges, offset: 0, index: 0)
        encoder.dispatchThreadgroups(MTLSize(width: (image.width + 15) / 16, height: (image.height + 15) / 16, depth: 1),
                                     threadsPerThreadgroup: MTLSize(width: 16, height: 16, depth: 1))
        encoder.endEncoding()
        command.commit()
        command.waitUntilCompleted()
        guard command.status == .completed else { return nil }
        let width = Int32(image.width), height = Int32(image.height)
        return overlay_crop(width, height, width, height, edges.contents().assumingMemoryBound(to: UInt32.self))
    }
}
