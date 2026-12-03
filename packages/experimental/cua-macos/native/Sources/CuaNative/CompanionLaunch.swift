// A companion is a Host-supplied executable this application starts as its own child, so the operating system
// attributes the companion's capture and input to this application and its grants cover the companion.
import Darwin
import Foundation
import Security

enum CompanionLaunch {
    /// Start `executable` as a child of this process with the connection to `socket` as its standard input and
    /// output; standard error stays this process's. The child is reaped on exit and otherwise unmanaged.
    static func start(executable: String, arguments: [String], socket: String) throws -> pid_t {
        guard executable.hasPrefix("/") else { throw RequestParameters.invalid("executable must be an absolute path") }
        try verify(executable)
        let connection = try connect(socket)
        defer { close(connection) }
        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_adddup2(&actions, connection, STDIN_FILENO)
        posix_spawn_file_actions_adddup2(&actions, connection, STDOUT_FILENO)
        posix_spawn_file_actions_addinherit_np(&actions, STDERR_FILENO)
        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        // Only the three standard descriptors reach the companion; the helper's sockets and locks stay private.
        posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_CLOEXEC_DEFAULT))
        let argv = ([executable] + arguments).map { strdup($0) } + [nil]
        let envp = ProcessInfo.processInfo.environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { for pointer in argv + envp { free(pointer) } }
        var pid: pid_t = 0
        let status = posix_spawn(&pid, executable, &actions, &attributes, argv, envp)
        guard status == 0 else {
            throw NativeFailure(code: "COMPANION_START", message: "Could not start \(executable): \(String(cString: strerror(status)))")
        }
        let child = pid
        Thread.detachNewThread {
            var result: Int32 = 0
            while waitpid(child, &result, 0) < 0 && errno == EINTR {}
        }
        return child
    }

    /// Admit only code signed by this application's team; an ad-hoc signed helper, which has no team, admits any
    /// validly signed executable.
    static func verify(_ executable: String) throws {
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
