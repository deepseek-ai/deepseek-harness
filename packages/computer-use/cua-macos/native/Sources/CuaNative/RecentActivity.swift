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
        let typing: TextWindowUse?
        var confirmed: Bool
        var firstInput: (source: String, notified: Bool)?
        var expiry: Task<Void, Never>?

        init(_ handle: String, start: UInt64, confirmed: Bool, typing: TextWindowUse?) {
            self.typing = typing
            self.handle = handle
            self.start = start
            self.confirmed = confirmed
        }
    }
    private struct Client {
        let duration: UInt64
        let readKey: UUID?
        let simulation: SystemInputEvents?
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
    func connect(_ owner: UUID, durationMs: Int, readKey: UUID? = nil, simulation: SystemInputEvents? = nil) {
        clients[owner] = Client(duration: UInt64(durationMs) * 1_000_000, readKey: readKey, simulation: simulation)
    }
    private func source(_ owner: UUID) -> String {
        clients[owner]?.simulation == nil ? "agent" : "external-input"
    }
    func simulatedAction(owner: UUID, target: ActivityTarget? = nil) {
        guard let events = clients[owner]?.simulation else { return }
        events.recordSimulatedInput(owner: owner, keyboard: false)
        if let target { claim(target, except: owner, at: now())("external-input") }
    }

    @discardableResult
    func release(_ held: HeldInputs, owner: UUID) throws -> [JSONValue] {
        guard clients[owner]?.simulation != nil else { return try held.release(connection: owner) }
        return try held.release(connection: owner) { recipient, mode in
            switch mode {
            case .systemPointer(_, let id), .windowPointer(_, let id):
                self.simulatedAction(owner: owner, target: ActivityTarget(process: recipient, windowID: id))
            case .keyboard(_, _, _, let system):
                // KeyboardInput already times the actual up. Only attribute the notice if focus is identifiable.
                guard self.hasInterests, let pid = system ? NativePlatform.frontPID() : recipient.pid,
                      let process = try? NativePlatform.identity(pid), system || process == recipient,
                      self.isTracked(process), let id = try? AXAccess.forInputObservation().focusedWindowID(pid),
                      ExternalInputMonitor.windowOwner(id) == pid else { return }
                self.dispatched(ActivityTarget(process: process, windowID: id), handle: nil, owner: owner)
            }
        }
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

    private func install(_ target: ActivityTarget, handle: String, owner: UUID, confirmed: Bool, typing: TextWindowUse? = nil, start: UInt64? = nil) -> Token? {
        guard let duration = clients[owner]?.duration, duration > 0 else { return nil }
        let token = Token(handle, start: start ?? now(), confirmed: confirmed, typing: typing)
        clients[owner]?.windows[target, default: []].append(token)
        token.expiry = Task { [weak self, weak token] in
            var remaining = duration
            repeat {
                do { try await Task.sleep(nanoseconds: remaining) } catch { return }
                guard !Task.isCancelled else { return }
                remaining = typing?.remaining(at: self?.now() ?? 0, duration: duration) ?? 0
            } while remaining > 0
            guard let token else { return }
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
    func arm(_ target: ActivityTarget, handle: String, owner: UUID, typing: TextWindowUse? = nil) {
        for previous in clients[owner]?.windows[target] ?? [] { remove(previous, from: target, owner: owner) }
        _ = install(target, handle: handle, owner: owner, confirmed: true, typing: typing, start: typing?.start)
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

    /// Keep eligible tokens until the native operation confirms dispatch, even if a hold outlasts their timers. A
    /// request can give up its turn before it dispatches, so the confirmation also reaches the watches that other
    /// clients began in the meantime.
    func beginAction(_ target: ActivityTarget, owner: UUID) -> @MainActor () -> Void {
        let notify = claim(target, except: owner, at: now())
        return {
            self.clients[owner]?.simulation?.recordSimulatedInput(owner: owner, keyboard: false)
            let source = self.source(owner)
            notify(source)
            self.claim(target, except: owner, at: self.now())(source)
        }
    }
    func dispatched(_ target: ActivityTarget, handle: String?, owner: UUID, typing: TextWindowUse? = nil) {
        claim(target, except: owner, at: typing?.start ?? now())(source(owner))
        if let handle { arm(target, handle: handle, owner: owner, typing: typing) }
    }
    private func claim(_ target: ActivityTarget, except owner: UUID?, at time: UInt64) -> @MainActor (String) -> Void {
        let recipients = clients.compactMap { id, client -> (UUID, [Token])? in
            guard id != owner, let windows = client.windows[target] else { return nil }
            let tokens = windows.filter { token in
                let last = token.typing?.lastPost ?? token.start
                return time >= token.start && max(time, last) - last < client.duration
            }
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
                    if let typing = token.typing, let later = typing.consume(at: time) {
                        _ = self.install(target, handle: token.handle, owner: id, confirmed: true, typing: typing, start: later)
                    }
                }
                if let confirmed { self.clients[id]?.pending.append((confirmed.handle, target.windowID, source)) }
            }
            self.updateMonitor()
        }
    }
}
