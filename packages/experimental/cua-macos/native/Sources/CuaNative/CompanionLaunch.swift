import Darwin
import Foundation
import Security

/// The control connection owns this child until it exits or the connection closes.
@MainActor final class CompanionLaunch {
    private let exitSource: DispatchSourceProcess
    private let readiness: FileHandle
    private var child: pid_t?

    private init(pid: pid_t, readiness: FileHandle) {
        self.readiness = readiness
        child = pid
        exitSource = DispatchSource.makeProcessSource(identifier: pid, eventMask: .exit, queue: .main)
        exitSource.setEventHandler { [weak self] in
            guard let self, let child = self.child else { return }
            self.child = nil
            self.exitSource.cancel()
            Self.reap(child)
        }
        exitSource.resume()
    }

    /// The capture child signals on fd 3 after writing its protocol handshake to the Host.
    func waitUntilReady() async throws {
        let reader = readiness
        defer { reader.closeFile() }
        try await withTaskCancellationHandler {
            let received = try await Task.detached { try reader.read(upToCount: 1) }.value
            try Task.checkCancellation()
            guard received == Data([1]) else {
                throw NativeFailure(code: "COMPANION_START", message: "The app-cast companion exited before its startup handshake")
            }
        } onCancel: {
            Task { @MainActor in self.terminate() }
        }
    }

    private func terminate() {
        // Only this owner reaps the child, so its PID cannot be reused before the signal.
        if let child { kill(child, SIGKILL) }
    }

    func stop() async {
        guard let child else { return }
        terminate()
        self.child = nil
        exitSource.cancel()
        await Task.detached { Self.reap(child) }.value
    }

    private nonisolated static func reap(_ child: pid_t) {
        var result: Int32 = 0
        while waitpid(child, &result, 0) < 0 && errno == EINTR {}
    }

    static func start(kind: String, socket: String, application: URL = Bundle.main.bundleURL) throws -> CompanionLaunch {
        guard kind == "app-cast" else { throw RequestParameters.invalid("Unsupported companion kind") }
        let bundled = application.resolvingSymlinksInPath().appendingPathComponent("Contents/Helpers/dsh-app-cast-helper")
        let executable = bundled.path
        guard bundled.resolvingSymlinksInPath().path == executable else {
            throw NativeFailure(code: "COMPANION_REJECTED", message: "The bundled app-cast executable must not be a symbolic link")
        }
        try verify(executable)
        let connection = try connect(socket)
        defer { close(connection) }
        let readiness = Pipe()
        defer { readiness.fileHandleForWriting.closeFile() }
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_adddup2(&actions, connection, STDIN_FILENO)
        posix_spawn_file_actions_adddup2(&actions, connection, STDOUT_FILENO)
        posix_spawn_file_actions_addinherit_np(&actions, STDERR_FILENO)
        posix_spawn_file_actions_adddup2(&actions, readiness.fileHandleForWriting.fileDescriptor, 3)
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        // Keep the helper's other sockets and locks private.
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))
        let argv = [strdup(executable), strdup("--companion"), nil]
        let envp = ProcessInfo.processInfo.environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { for pointer in argv + envp { free(pointer) } }
        var pid: pid_t = 0
        let status = posix_spawn(&pid, executable, &actions, &attributes, argv, envp)
        guard status == 0 else {
            throw NativeFailure(code: "COMPANION_START", message: "Could not start \(executable): \(String(cString: strerror(status)))")
        }
        return CompanionLaunch(pid: pid, readiness: readiness.fileHandleForReading)
    }

    /// Verify the bundled executable and, for a team-signed application, its signing team.
    private static func verify(_ executable: String) throws {
        var code: SecStaticCode?
        guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: executable) as CFURL, [], &code) == errSecSuccess, let code else {
            throw NativeFailure(code: "COMPANION_REJECTED", message: "Companion executable is not signed code: \(executable)")
        }
        var requirement: SecRequirement?
        if let team = ownTeamIdentifier() {
            let text = "anchor apple generic and certificate leaf[subject.OU] = \"\(team)\"" as CFString
            guard SecRequirementCreateWithString(text, [], &requirement) == errSecSuccess else {
                throw NativeFailure(code: "COMPANION_REJECTED", message: "Could not express the companion signing requirement")
            }
        }
        guard SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSStrictValidate), requirement) == errSecSuccess else {
            throw NativeFailure(code: "COMPANION_REJECTED", message: "Companion executable is not signed by this application's team: \(executable)")
        }
    }

    private static func ownTeamIdentifier() -> String? {
        var running: SecCode?
        guard SecCodeCopySelf([], &running) == errSecSuccess, let running else { return nil }
        var code: SecStaticCode?
        guard SecCodeCopyStaticCode(running, [], &code) == errSecSuccess, let code else { return nil }
        var information: CFDictionary?
        guard SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let fields = information as? [String: Any] else { return nil }
        return fields[kSecCodeInfoTeamIdentifier as String] as? String
    }

    private static func connect(_ path: String) throws -> Int32 {
        guard path.hasPrefix("/"), !path.utf8.contains(0) else { throw RequestParameters.invalid("socket must be an absolute Unix socket path") }
        var address = sockaddr_un()
        let capacity = MemoryLayout.size(ofValue: address.sun_path)
        guard path.utf8.count < capacity else { throw RequestParameters.invalid("socket path is too long for a Unix socket") }
        address.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutablePointer(to: &address.sun_path) { pointer in
            pointer.withMemoryRebound(to: CChar.self, capacity: capacity) { bytes in
                _ = path.withCString { strlcpy(bytes, $0, capacity) }
            }
        }
        let descriptor = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw NativeFailure(code: "COMPANION_START", message: "Could not create the companion socket: \(String(cString: strerror(errno)))") }
        let connected = withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard connected == 0 else {
            let failure = errno
            close(descriptor)
            throw NativeFailure(code: "COMPANION_START", message: "Could not connect the companion socket \(path): \(String(cString: strerror(failure)))")
        }
        return descriptor
    }
}
