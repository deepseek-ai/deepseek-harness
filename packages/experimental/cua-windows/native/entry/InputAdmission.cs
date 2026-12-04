// A definite refusal is possible only before this request's first desktop side effect.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class InputAdmission(Action check)
{
    private bool started;

    internal void Begin()
    {
        if (started) return;
        check();
        started = true;
    }
}
