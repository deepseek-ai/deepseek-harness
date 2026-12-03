// Companion launch admits only signed code and hands the child the socket as its standard streams.
import Darwin
import Foundation
import Testing
@testable import CuaNative

private func failureCode(_ operation: () throws -> pid_t) -> String? {
    do { _ = try operation(); return nil } catch let failure as NativeFailure { return failure.code } catch { return error.localizedDescription }
}

@Suite struct CompanionLaunchTests {
    @Test func rejectsARelativeExecutableBeforeTouchingTheSocket() {
        #expect(failureCode { try CompanionLaunch.start(executable: "bin/cat", arguments: [], socket: "/nonexistent/companion.sock") } == "INVALID_ARGUMENT")
    }

    @Test func rejectsAnUnsignedExecutable() throws {
        let script = FileManager.default.temporaryDirectory.appendingPathComponent("dsh-companion-\(UUID().uuidString)")
        try Data("#!/bin/sh\nexit 0\n".utf8).write(to: script)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: script.path)
        defer { try? FileManager.default.removeItem(at: script) }
        #expect(failureCode { try CompanionLaunch.start(executable: script.path, arguments: [], socket: "/nonexistent/companion.sock") } == "COMPANION_REJECTED")
    }

    @Test func reportsAMissingSocketOfASignedExecutable() {
        #expect(failureCode { try CompanionLaunch.start(executable: "/bin/cat", arguments: [], socket: "/nonexistent/companion.sock") } == "COMPANION_START")
    }

    @Test func startsASignedExecutableWithTheSocketAsItsStandardStreams() throws {
        let path = "/tmp/dsh-companion-\(UUID().uuidString.prefix(8)).sock"
        let listener = try listen(path)
        defer { close(listener); unlink(path) }
        let pid = try CompanionLaunch.start(executable: "/bin/cat", arguments: [], socket: path)
        let accepted = accept(listener, nil, nil)
        try #require(accepted >= 0)
        defer { close(accepted) }
        let probe = Array("ping\n".utf8)
        #expect(probe.withUnsafeBytes { write(accepted, $0.baseAddress, $0.count) } == probe.count)
        var echoed = [UInt8](repeating: 0, count: probe.count)
        var received = 0
        while received < probe.count {
            let count = echoed.withUnsafeMutableBytes { read(accepted, $0.baseAddress! + received, probe.count - received) }
            try #require(count > 0)
            received += count
        }
        #expect(echoed == probe)
        // Ending the input ends the companion, which the helper reaps.
        shutdown(accepted, SHUT_WR)
        let deadline = Date().addingTimeInterval(10)
        while kill(pid, 0) == 0, Date() < deadline { usleep(20_000) }
        #expect(kill(pid, 0) != 0)
    }

    private func listen(_ path: String) throws -> Int32 {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let capacity = MemoryLayout.size(ofValue: address.sun_path)
        withUnsafeMutablePointer(to: &address.sun_path) { pointer in
            pointer.withMemoryRebound(to: CChar.self, capacity: capacity) { bytes in
                _ = path.withCString { strlcpy(bytes, $0, capacity) }
            }
        }
        let listener = socket(AF_UNIX, SOCK_STREAM, 0)
        try #require(listener >= 0)
        let bound = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        try #require(bound == 0)
        try #require(Darwin.listen(listener, 1) == 0)
        return listener
    }
}
