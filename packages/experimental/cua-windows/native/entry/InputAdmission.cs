// A definite refusal is possible only before this request's first desktop side effect.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class InputAdmission(Func<long> inputAge)
{
    private bool started;

    internal void Begin()
    {
        if (started) return;
        if (inputAge() < 300)
            throw new NativeFailure("USER_ACTIVE", "The user is operating this PC. This action was not executed.");
        started = true;
    }
}
