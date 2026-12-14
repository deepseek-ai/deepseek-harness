// Companion launch admits only signed code and hands the child the socket as its standard streams.
import Darwin
import Foundation
import Testing
@testable import CuaNative

private func failureCode(_ operation: () throws -> CompanionLaunch) -> String? {
    do { _ = try operation(); return nil } catch let failure as NativeFailure { return failure.code } catch { return error.localizedDescription }
}

@MainActor @Suite struct CompanionLaunchTests {
    private func fixture(signed: Bool = true) throws -> URL {
        let app = FileManager.default.temporaryDirectory.appendingPathComponent("cast-\(UUID().uuidString).app")
        let executable = app.appendingPathComponent("Contents/Helpers/dsh-app-cast-helper")
        try FileManager.default.createDirectory(at: executable.deletingLastPathComponent(), withIntermediateDirectories: true)
        if signed {
            try FileManager.default.copyItem(atPath: "/usr/bin/true", toPath: executable.path)
            // A platform binary copied out of the system volume needs a local signature to run as a fixture.
            let sign = Process()
            sign.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
            sign.arguments = ["--force", "--sign", "-", executable.path]
            try sign.run()
            sign.waitUntilExit()
            try #require(sign.terminationStatus == 0)
        }
        else { try Data("#!/bin/sh\nexit 0\n".utf8).write(to: executable) }
        return app
    }

    @Test func rejectsAnUnknownCompanionBeforeConnecting() {
        #expect(failureCode { try CompanionLaunch.start(kind: "/bin/cat", socket: "/nonexistent/companion.sock") } == "INVALID_ARGUMENT")
    }

    @Test func rejectsAnUnsignedBundledExecutable() throws {
        let app = try fixture(signed: false)
        defer { try? FileManager.default.removeItem(at: app) }
        #expect(failureCode { try CompanionLaunch.start(kind: "app-cast", socket: "/nonexistent/companion.sock", application: app) } == "COMPANION_REJECTED")
    }

    @Test func rejectsALinkToSignedCodeOutsideTheBundle() throws {
        let app = try fixture(signed: false)
        defer { try? FileManager.default.removeItem(at: app) }
        let executable = app.appendingPathComponent("Contents/Helpers/dsh-app-cast-helper")
        try FileManager.default.removeItem(at: executable)
        try FileManager.default.createSymbolicLink(atPath: executable.path, withDestinationPath: "/bin/cat")
        #expect(failureCode { try CompanionLaunch.start(kind: "app-cast", socket: "/nonexistent/companion.sock", application: app) } == "COMPANION_REJECTED")
    }

    @Test func reportsAMissingSocket() throws {
        let app = try fixture()
        defer { try? FileManager.default.removeItem(at: app) }
        #expect(failureCode { try CompanionLaunch.start(kind: "app-cast", socket: "/nonexistent/companion.sock", application: app) } == "COMPANION_START")
    }

    @Test func rejectsAChildThatExitsWithoutConfirmingReadiness() async throws {
        let app = try fixture()
        defer { try? FileManager.default.removeItem(at: app) }
        let path = "/tmp/dsh-companion-\(UUID().uuidString.prefix(8)).sock"
        let listener = try listen(path)
        defer { close(listener); unlink(path) }
        let child = try CompanionLaunch.start(kind: "app-cast", socket: path, application: app)
        do {
            try await child.waitUntilReady()
            Issue.record("Startup succeeded without the companion handshake")
        } catch let failure as NativeFailure { #expect(failure.code == "COMPANION_START") }
        await child.stop()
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
