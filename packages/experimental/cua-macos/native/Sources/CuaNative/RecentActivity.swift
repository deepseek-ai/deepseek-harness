// Each connection owns one expiring watch per window it uses.
import Foundation
import Darwin

struct ActivityTarget: Hashable, Sendable {
    let process: ProcessIdentity
    let windowID: UInt32
}

@MainActor final class RecentActivity {
    private struct Token {
        let handle: String
        let start: UInt64
        let expiry: Task<Void, Never>
    }
    private struct Client {
        let duration: UInt64
        let notify: (String, UInt32, String) -> Void
        var windows: [ActivityTarget: Token] = [:]
    }
    private var clients: [UUID: Client] = [:]
    private let now: () -> UInt64
    private let uptime: () -> UInt64
    private let monitoring: (Bool) -> Void

    init(now: @escaping () -> UInt64 = { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) },
         uptime: @escaping () -> UInt64 = { clock_gettime_nsec_np(CLOCK_UPTIME_RAW) },
         monitoring: @escaping (Bool) -> Void) {
        self.now = now
        self.uptime = uptime
        self.monitoring = monitoring
    }
    func connect(_ owner: UUID, durationMs: Int, notify: @escaping (String, UInt32, String) -> Void) {
        clients[owner] = Client(duration: UInt64(durationMs) * 1_000_000, notify: notify)
    }
    func disconnect(_ owner: UUID) {
        if let client = clients.removeValue(forKey: owner) {
            for token in client.windows.values { token.expiry.cancel() }
            updateMonitor()
        }
    }
    var hasInterests: Bool { clients.values.contains { !$0.windows.isEmpty } }

    func arm(_ target: ActivityTarget, handle: String, owner: UUID) {
        guard let duration = clients[owner]?.duration else { return }
        clients[owner]?.windows[target]?.expiry.cancel()
        let expiry = Task { [weak self] in
            do { try await Task.sleep(nanoseconds: duration) } catch { return }
            guard !Task.isCancelled else { return }
            self?.clients[owner]?.windows.removeValue(forKey: target)
            self?.updateMonitor()
        }
        clients[owner]?.windows[target] = Token(handle: handle, start: now(), expiry: expiry)
        monitoring(true)
    }
    private func updateMonitor() { monitoring(hasInterests) }
    var watchedProcesses: Set<ProcessIdentity> {
        Set(clients.values.flatMap { $0.windows.keys.map(\.process) })
    }
    func isTracked(_ process: ProcessIdentity) -> Bool {
        clients.values.contains { $0.windows.keys.contains { $0.process == process } }
    }
    /// Quartz timestamps exclude sleep. Translate the event time before testing the watch interval.
    func recordExternal(_ target: ActivityTarget, eventUptime: UInt64) {
        let awake = uptime()
        let current = now()
        guard awake >= eventUptime, current >= awake - eventUptime else { return }
        consume(target, except: nil, at: current - (awake - eventUptime))
        updateMonitor()
    }
    func dispatched(_ target: ActivityTarget, handle: String?, owner: UUID) {
        consume(target, except: owner, at: now())
        if let handle, clients[owner] != nil { arm(target, handle: handle, owner: owner) }
        else { updateMonitor() }
    }
    private func consume(_ target: ActivityTarget, except owner: UUID?, at time: UInt64) {
        for id in clients.keys where id != owner {
            guard let client = clients[id], let token = client.windows[target],
                  time >= token.start, time - token.start < client.duration else { continue }
            clients[id]?.windows.removeValue(forKey: target)
            token.expiry.cancel()
            client.notify(token.handle, target.windowID, owner == nil ? "external-input" : "agent")
        }
    }
}
