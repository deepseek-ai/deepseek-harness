// AX hit-test recovery is limited to reads within the original deadline.
import ApplicationServices
import Testing
@testable import CuaNative

@Test(arguments: [[AXError.success], [.cannotComplete, .success], [.cannotComplete, .cannotComplete, .success],
                  [.cannotComplete, .cannotComplete, .cannotComplete], [.cannotComplete, .apiDisabled],
                  [.noValue], [.illegalArgument], [.invalidUIElement]])
func hoverHitTestReturnsTheFirstDefinitiveResult(_ responses: [AXError]) async throws {
    var now = ContinuousClock.now
    var reads: [Duration] = []
    var delays: [Int] = []
    let result = try await AXHover.hitTest(until: now + .seconds(1), now: { now }, pause: { delay in
        delays.append(delay)
        now += .milliseconds(delay)
    }) { budget in
        reads.append(budget)
        return try #require(responses.indices.contains(reads.count - 1) ? responses[reads.count - 1] : nil)
    }
    #expect(result == responses.last)
    #expect(delays == Array([50, 100].prefix(responses.count - 1)))
    #expect(reads == Array([Duration.milliseconds(1000), .milliseconds(950), .milliseconds(850)].prefix(responses.count)))
}

@Test func hoverHitTestCannotStartAnotherReadAfterItsDeadline() async throws {
    for oversleep in [false, true] {
        var now = ContinuousClock.now
        let budget = Duration.milliseconds(oversleep ? 80 : 50)
        var reads = 0
        var waits = 0
        let result = try await AXHover.hitTest(until: now + budget, now: { now }, pause: { _ in
            waits += 1
            now += budget
        }) { _ in
            reads += 1
            return .cannotComplete
        }
        #expect(result == .cannotComplete)
        #expect(reads == 1)
        #expect(waits == (oversleep ? 1 : 0))
    }
}

@Test func cancelledHoverWaitDoesNotRepeatTheRead() async {
    let latch = CancellationLatch()
    let now = ContinuousClock.now
    var reads = 0
    do {
        _ = try await AXHover.hitTest(until: now + .seconds(1), now: { now }, pause: { _ in
            latch.cancel()
            try latch.check()
        }) { _ in
            reads += 1
            return .cannotComplete
        }
        Issue.record("Expected cancellation")
    } catch let error as NativeFailure {
        #expect(error.code == "NATIVE_CANCELLED")
    } catch { Issue.record("Unexpected error: \(error)") }
    #expect(reads == 1)
}
