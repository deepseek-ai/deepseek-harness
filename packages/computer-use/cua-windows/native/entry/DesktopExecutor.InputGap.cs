// A successful probe holds the desktop slot through dispatch, except while the request waits for the client's answer
// to a prepare frame. A busy probe releases it before sleeping.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed partial class DesktopExecutor
{
    private async Task<object> ExecuteWithInputGapAsync(NativeRequest request, ClientState state,
        RequestContext context, InputGapPolicy? policy, CancellationToken token)
    {
        var admitted = false;
        async Task Admit()
        {
            await AdmitAsync(state, request.Method, policy, token);
            admitted = true;
        }
        await Admit();
        try
        {
            // The wait for the client's answer to a prepare frame runs without the desktop slot, so that other
            // connections' requests proceed. The request then passes the same admission again: other requests and
            // the user may have acted during the wait.
            return await ExecuteAdmitted(request, state, context, async wait =>
            {
                admitted = false;
                queue.Release();
                await wait();
                await Admit();
            });
        }
        finally { if (admitted) queue.Release(); }
    }

    // Returns holding the desktop slot, once the input gap that the policy asks for is confirmed.
    private async Task AdmitAsync(ClientState state, string method, InputGapPolicy? policy, CancellationToken token)
    {
        long? deadline = policy is null ? null : InputClock() + policy.MaxWaitMs;
        bool finalProbe = false;
        while (true)
        {
            await EnterDesktopQueueAsync(deadline, token);
            var ready = false;
            try
            {
                token.ThrowIfCancellationRequested();
                ready = policy is null || GapReady(state, policy, deadline!.Value, finalProbe);
            }
            finally { if (!ready) queue.Release(); }
            if (policy is null || ready) return;

            long remaining = deadline!.Value - InputClock();
            if (finalProbe || remaining <= 0)
            {
                var input = policy.Events == InputEvents.All ? "user input" : "keyboard activity";
                throw new NativeFailure("USER_ACTIVE", $"Recent {input} on this PC. {method} was not performed.");
            }
            int wait = (int)Math.Min(policy.QuietForMs, remaining);
            finalProbe = wait == remaining;
            await WaitForProbeAsync(wait, token);
        }
    }

    private bool GapReady(ClientState state, InputGapPolicy policy, long deadline, bool finalProbe)
    {
        long late = InputClock() - deadline;
        if (late > 0 && !finalProbe) throw GapTimeout();
        // Lateness is measured on entry. IdleTime reads the input clock at sampling time.
        if (IdleTime(state, policy.Events) is not long age) return true;
        if (age < policy.QuietForMs) return false;
        if (late > 0 && age - policy.QuietForMs < late) throw GapTimeout();
        return true;
    }

    private async Task EnterDesktopQueueAsync(long? deadline, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        if (queue.Wait(0)) return;
        int timeout = deadline is long end ? (int)Math.Max(0, Math.Min(int.MaxValue, end - InputClock())) : Timeout.Infinite;
        if (!await queue.WaitAsync(timeout, token)) throw QueueTimeout();
        if (deadline.HasValue && InputClock() > deadline.Value)
        {
            queue.Release();
            throw QueueTimeout();
        }
    }

    private static NativeFailure QueueTimeout() => new("DESKTOP_QUEUE_TIMEOUT",
        "The desktop queue was busy through the wait deadline. The requested action was not performed.");
    private static NativeFailure GapTimeout() => new("INPUT_GAP_TIMEOUT",
        "The input gap was not confirmed by the deadline. The requested action was not performed.");
}
