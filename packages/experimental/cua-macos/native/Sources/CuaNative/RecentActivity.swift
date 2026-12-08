// Each connection owns one expiring watch per window it uses.
import Foundation
import Darwin

struct ActivityTarget: Hashable, Sendable {
    let process: ProcessIdentity
    let windowID: UInt32
}

@MainActor final class RecentActivity {
    private final class Token {
        let handle: String
        let start: UInt64
        var confirmed: Bool
        var firstInput: (source: String, notified: Bool)?
        var expiry: Task<Void, Never>?

        init(_ handle: String, start: UInt64, confirmed: Bool) {
            self.handle = handle
            self.start = start
            self.confirmed = confirmed
        }
    }
    private struct Client {
        let duration: UInt64
        let readKey: UUID?
        var pending: [(handle: String, window: UInt32, source: String)] = []
        // A pending read shares a window with the last successful watch until the read settles.
        var windows: [ActivityTarget: [Token]] = [:]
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
    func connect(_ owner: UUID, durationMs: Int, readKey: UUID? = nil) {
        clients[owner] = Client(duration: UInt64(durationMs) * 1_000_000, readKey: readKey)
    }
    /// A private read connection can drain only the live owner that supplied its read key.
    func take(owner: UUID, readKey: UUID? = nil) -> [JSONValue] {
        let id: UUID
        if let readKey {
            guard let match = clients.first(where: { $0.value.readKey == readKey }) else { return [] }
            id = match.key
        } else { id = owner }
        guard let pending = clients[id]?.pending else { return [] }
        clients[id]?.pending.removeAll()
        return pending.map { .object(["appHandle": .string($0.handle), "windowId": .string(String($0.window)), "source": .string($0.source)]) }
    }
    func disconnect(_ owner: UUID) {
        guard let client = clients.removeValue(forKey: owner) else { return }
        for tokens in client.windows.values { for token in tokens { token.expiry?.cancel() } }
        updateMonitor()
    }
    var hasInterests: Bool { clients.values.contains { !$0.windows.isEmpty } }
    var watchedProcesses: Set<ProcessIdentity> { Set(clients.values.flatMap { $0.windows.keys.map(\.process) }) }
    func isTracked(_ process: ProcessIdentity) -> Bool {
        clients.values.contains { $0.windows.keys.contains { $0.process == process } }
    }
    private func updateMonitor() { monitoring(hasInterests) }

    private func install(_ target: ActivityTarget, handle: String, owner: UUID, confirmed: Bool) -> Token? {
        guard let duration = clients[owner]?.duration else { return nil }
        let token = Token(handle, start: now(), confirmed: confirmed)
        clients[owner]?.windows[target, default: []].append(token)
        token.expiry = Task { [weak self, weak token] in
            do { try await Task.sleep(nanoseconds: duration) } catch { return }
            guard !Task.isCancelled, let token else { return }
            self?.remove(token, from: target, owner: owner)
            self?.updateMonitor()
        }
        monitoring(true)
        return token
    }
    private func remove(_ token: Token, from target: ActivityTarget, owner: UUID) {
        token.expiry?.cancel()
        clients[owner]?.windows[target]?.removeAll { $0 === token }
        if clients[owner]?.windows[target]?.isEmpty == true { clients[owner]?.windows.removeValue(forKey: target) }
    }
    func arm(_ target: ActivityTarget, handle: String, owner: UUID) {
        for previous in clients[owner]?.windows[target] ?? [] { remove(previous, from: target, owner: owner) }
        _ = install(target, handle: handle, owner: owner, confirmed: true)
    }

    /// Input during sampling belongs to the new watch only if the read succeeds. An older watch remains eligible independently.
    func withObservation(_ target: ActivityTarget, handle: String, owner: UUID,
                         read: @MainActor () async throws -> JSONValue) async throws -> JSONValue {
        let previous = clients[owner]?.windows[target] ?? []
        guard let token = install(target, handle: handle, owner: owner, confirmed: false) else { return try await read() }
        defer { updateMonitor() }
        do {
            let result = try await read()
            for old in previous { remove(old, from: target, owner: owner) }
            token.confirmed = true
            if let hit = token.firstInput, !hit.notified { clients[owner]?.pending.append((handle, target.windowID, hit.source)) }
            return result
        } catch {
            remove(token, from: target, owner: owner)
            throw error
        }
    }

    /// Quartz timestamps exclude sleep. Translate event time before matching it to a watch.
    func recordExternal(_ target: ActivityTarget, eventUptime: UInt64) {
        let awake = uptime()
        let current = now()
        guard awake >= eventUptime, current >= awake - eventUptime else { return }
        let time = current - (awake - eventUptime)
        claim(target, except: nil, at: time)("external-input")
    }

    /// Keep eligible tokens until the native operation confirms dispatch, even if a hold outlasts their timers.
    func beginAction(_ target: ActivityTarget, owner: UUID) -> @MainActor () -> Void {
        let notify = claim(target, except: owner, at: now())
        return { notify("agent") }
    }
    func dispatched(_ target: ActivityTarget, handle: String?, owner: UUID) {
        beginAction(target, owner: owner)()
        if let handle { arm(target, handle: handle, owner: owner) }
    }
    private func claim(_ target: ActivityTarget, except owner: UUID?, at time: UInt64) -> @MainActor (String) -> Void {
        let recipients = clients.compactMap { id, client -> (UUID, [Token])? in
            guard id != owner, let windows = client.windows[target] else { return nil }
            let tokens = windows.filter { time >= $0.start && time - $0.start < client.duration }
            return tokens.isEmpty ? nil : (id, tokens)
        }
        return { source in
            for (id, tokens) in recipients {
                guard self.clients[id] != nil else { continue }
                let hits = tokens.filter { $0.firstInput == nil }
                let confirmed = hits.first { $0.confirmed }
                for token in hits {
                    token.firstInput = (source, confirmed != nil)
                    self.remove(token, from: target, owner: id)
                }
                if let confirmed { self.clients[id]?.pending.append((confirmed.handle, target.windowID, source)) }
            }
            self.updateMonitor()
        }
    }
}
