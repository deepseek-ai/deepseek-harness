import Foundation
import IOSurface
import QuartzCore

/// Tightly packed RGBA rows of one drawable, for the border tests and the resize benchmark. Its layer must have
/// `framebufferOnly` off; the animator keeps it on and never reads border pixels.
func copyRGBA(_ drawable: any CAMetalDrawable) -> [UInt8] {
    let w = drawable.texture.width
    let h = drawable.texture.height
    var out = [UInt8](repeating: 0, count: w * h * 4)
    guard let surface = drawable.texture.iosurface else { return out }
    IOSurfaceLock(surface, .readOnly, nil)
    defer { IOSurfaceUnlock(surface, .readOnly, nil) }
    let stride = IOSurfaceGetBytesPerRow(surface)
    let base = IOSurfaceGetBaseAddress(surface)
    // Rows leave the surface in one copy each: reading its memory byte by byte is slow.
    out.withUnsafeMutableBytes { rows in
        for y in 0..<h { memcpy(rows.baseAddress! + y * w * 4, base + y * stride, w * 4) }
    }
    for i in Swift.stride(from: 0, to: out.count, by: 4) { out.swapAt(i, i + 2) }
    return out
}
