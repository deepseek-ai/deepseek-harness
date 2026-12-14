// Exact-window foreground requests adapted from Cua Driver's make_exact_window_key (native/upstream.json).
import Foundation

/// Makes one window the key window of its frontmost application through SkyLight process SPI.
/// Accessibility can then raise that exact window, which lets macOS follow it to its Space.
final class ExactWindowFocus {
    private typealias ConnectionID = @convention(c) () -> UInt32
    private typealias SetFrontProcess = @convention(c) (UnsafeRawPointer, UInt32, UInt32) -> Int32
    private typealias PostEventRecord = @convention(c) (UnsafeRawPointer, UnsafePointer<UInt8>) -> Int32
    private typealias WindowOwner = @convention(c) (UInt32, UInt32, UnsafeMutablePointer<UInt32>) -> Int32
    private typealias ConnectionPSN = @convention(c) (UInt32, UnsafeMutableRawPointer) -> Int32
    private typealias ProcessForPID = @convention(c) (pid_t, UnsafeMutableRawPointer) -> OSStatus
    private typealias ProcessPID = @convention(c) (UnsafeRawPointer, UnsafeMutablePointer<pid_t>) -> OSStatus

    /// kCPSUserGenerated lets AppKit install the requested native key window.
    private static let userGenerated: UInt32 = 0x200

    private let library: UnsafeMutableRawPointer?
    private let connectionID: ConnectionID?
    private let setFrontProcess: SetFrontProcess?
    private let postEventRecord: PostEventRecord?
    private let windowOwner: WindowOwner?
    private let connectionPSN: ConnectionPSN?
    private let processForPID: ProcessForPID?
    private let processPID: ProcessPID?

    init() {
        let library = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY | RTLD_LOCAL)
        self.library = library
        func load<T>(_ names: [String], as type: T.Type) -> T? {
            for name in names {
                if let library, let address = dlsym(library, name) { return unsafeBitCast(address, to: type) }
                if let address = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) { return unsafeBitCast(address, to: type) }
            }
            return nil
        }
        connectionID = load(["CGSMainConnectionID"], as: ConnectionID.self)
        setFrontProcess = load(["SLPSSetFrontProcessWithOptions", "_SLPSSetFrontProcessWithOptions"], as: SetFrontProcess.self)
        postEventRecord = load(["SLPSPostEventRecordTo"], as: PostEventRecord.self)
        windowOwner = load(["SLSGetWindowOwner"], as: WindowOwner.self)
        connectionPSN = load(["SLSGetConnectionPSN"], as: ConnectionPSN.self)
        // ApplicationServices/HIServices/Processes.h defines both deprecated PSN conversions.
        processForPID = load(["GetProcessForPID"], as: ProcessForPID.self)
        processPID = load(["GetProcessPID"], as: ProcessPID.self)
    }

    deinit {
        if let library { dlclose(library) }
    }

    /// The 248-byte WindowServer record that marks `windowID` as key (kind 0x01) or main (kind 0x02).
    static func keyWindowRecord(_ windowID: UInt32, kind: UInt8) -> [UInt8] {
        var record = [UInt8](repeating: 0, count: 0xF8)
        record[0x04] = 0xF8
        record[0x08] = kind
        record[0x3A] = 0x10
        withUnsafeBytes(of: windowID.littleEndian) { bytes in
            for index in 0..<4 { record[0x3C + index] = bytes[index] }
        }
        for index in 0x20..<0x30 { record[index] = 0xFF }
        return record
    }

    /// Request `pid` in front with `windowID` as its key window. The request does not raise the window or switch Spaces.
    /// - Throws: `BACKGROUND_RESTORE_UNAVAILABLE` when the SPI is missing, the process cannot be resolved or WindowServer refuses a step.
    func focus(pid: Int32, windowID: UInt32) throws {
        try withExtendedLifetime(self) {
            guard let setFrontProcess, let postEventRecord else {
                throw Self.refused("This macOS version does not provide the window focus request.")
            }
            let psn = try processSerialNumber(pid: pid, windowID: windowID)
            try psn.withUnsafeBytes { serial in
                guard let address = serial.baseAddress else { throw Self.refused("Cannot address the process of window \(windowID).") }
                guard setFrontProcess(address, windowID, Self.userGenerated) == 0 else {
                    throw Self.refused("macOS refused to bring the application of window \(windowID) to the front.")
                }
                for kind: UInt8 in [0x01, 0x02] {
                    let record = Self.keyWindowRecord(windowID, kind: kind)
                    let status = record.withUnsafeBufferPointer { postEventRecord(address, $0.baseAddress!) }
                    guard status == 0 else { throw Self.refused("macOS refused to make window \(windowID) the key window.") }
                }
            }
        }
    }

    /// The window owner's connection identifies hosted windows; the PID lookup covers systems without that SPI.
    /// Either result must convert back to `pid`.
    private func processSerialNumber(pid: Int32, windowID: UInt32) throws -> [UInt8] {
        var psn = [UInt8](repeating: 0, count: 8)
        var resolved = false
        if let connectionID, let windowOwner, let connectionPSN {
            var owner: UInt32 = 0
            if windowOwner(connectionID(), windowID, &owner) == 0, owner != 0 {
                resolved = psn.withUnsafeMutableBytes { connectionPSN(owner, $0.baseAddress!) } == 0
            }
        }
        if !resolved, let processForPID {
            resolved = psn.withUnsafeMutableBytes { processForPID(pid, $0.baseAddress!) } == noErr
        }
        var resolvedPID: pid_t = 0
        guard resolved, let processPID, psn.withUnsafeBytes({ processPID($0.baseAddress!, &resolvedPID) }) == noErr,
              resolvedPID == pid else {
            throw Self.refused("Cannot identify the process that owns window \(windowID).")
        }
        return psn
    }

    private static func refused(_ reason: String) -> NativeFailure {
        elsewhere(reason)
    }
}
