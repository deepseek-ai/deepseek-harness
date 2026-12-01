// The desktop slot remains available to reads and releases during a busy operation's single wait.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class InputAdmission
{
    private sealed class BusyBeforeDispatch : Exception { }

    internal static async Task<T> Run<T>(SemaphoreSlim queue, Func<long> inputAge,
        Func<int, CancellationToken, Task> delay, CancellationToken cancellation, Func<Action, Task<T>> operation)
    {
        for (var waited = false; ; waited = true)
        {
            await queue.WaitAsync(cancellation);
            try
            {
                void CheckInput()
                {
                    cancellation.ThrowIfCancellationRequested();
                    if (inputAge() >= 300) return;
                    if (waited) throw new NativeFailure("USER_ACTIVE", "The user is operating this PC. This action was not executed.");
                    throw new BusyBeforeDispatch();
                }
                if (waited) CheckInput();
                var started = false;
                return await operation(() =>
                {
                    if (started) return;
                    CheckInput();
                    started = true;
                });
            }
            catch (BusyBeforeDispatch) { /* No desktop effect has started. Resolve the target again after the wait. */ }
            finally { queue.Release(); }
            await delay(2000, cancellation);
        }
    }
}
