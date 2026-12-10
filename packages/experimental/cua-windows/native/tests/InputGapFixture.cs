// The portable tests compile the production executor loop with controlled clock, delay and action endpoints.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class ClientState { }
internal sealed class RequestContext { }

internal sealed partial class DesktopExecutor(SemaphoreSlim queue, Func<long> clock, Func<InputEvents, long?> sample,
    Func<int, CancellationToken, Task> wait, Func<Task<object>> action)
{
    private long InputClock() => clock();
    private long? IdleTime(InputEvents events) => sample(events);
    private Task WaitForProbeAsync(int milliseconds, CancellationToken token) => wait(milliseconds, token);
    private Task<object> ExecuteAdmitted(NativeRequest request, ClientState state, RequestContext context) => action();

    internal Task<object> Run(string method, InputGapPolicy? policy, CancellationToken token = default) =>
        ExecuteWithInputGapAsync(new NativeRequest("test", method, default), new(), new(), policy, token);
}
