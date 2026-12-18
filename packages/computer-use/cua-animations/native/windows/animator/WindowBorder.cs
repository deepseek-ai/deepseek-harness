// Zero-readback DirectComposition border surface: plays a 2 s GPU entrance, then settles and throttles resize bakes.
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Threading;
using Forms = System.Windows.Forms;

namespace DeepSeek.Cua.Animations;

internal sealed class WindowBorder : Forms.NativeWindow, IDisposable
{
    private readonly Dispatcher dispatcher;
    private readonly DispatcherTimer alarm;
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private BorderBands? bands;
    private BorderGrid? desired, installed;
    private long? appearedAtMs;
    private long periodicMs, settleMs;
    private bool baking, unavailable, closed, frozen;
    private byte alpha = 255;

    internal bool IsAvailable => !unavailable && !closed && Handle != IntPtr.Zero;

    /// While set, the border bakes no frame: `Layout` still stretches the frame on screen to a new grid. Clearing
    /// it bakes what the grid or an unfinished entrance still needs, without replaying the entrance.
    internal bool Frozen
    {
        set
        {
            if (frozen == value) return;
            frozen = value;
            if (!value) Schedule();
        }
    }

    /// Opacity of the whole border window, from 0 to 1. A hidden border keeps the opacity it had.
    internal double Opacity
    {
        set
        {
            var next = (byte)Math.Round(255 * value);
            if (next == alpha || !IsAvailable) return;
            if (SetLayeredWindowAttributes(Handle, 0, next, 2)) alpha = next;
            else Animator.Report("NATIVE_BORDER_WINDOW", new Win32Exception());
        }
    }

    internal WindowBorder()
    {
        dispatcher = Dispatcher.CurrentDispatcher;
        CreateHandle(new Forms.CreateParams
        {
            Caption = "DSH window border",
            Style = unchecked((int)0x80000000),
            ExStyle = 0x08000000 | 0x80 | 0x20 | 0x80000 | 0x00200000,
            Width = 1,
            Height = 1,
        });
        if (!SetLayeredWindowAttributes(Handle, 0, 255, 2))
        {
            var error = new Win32Exception();
            DestroyHandle();
            Animator.Report("NATIVE_BORDER_WINDOW", error);
            unavailable = true;
        }
        else if (!SetWindowDisplayAffinity(Handle, 0x11))
        {
            Animator.Report("NATIVE_FEEDBACK_CAPTURE", new Win32Exception());
        }
        alarm = new DispatcherTimer(DispatcherPriority.Render, dispatcher) { Interval = TimeSpan.FromMilliseconds(16) };
        alarm.Tick += (_, _) =>
        {
            alarm.Stop();
            Schedule();
        };
    }

    protected override void WndProc(ref Forms.Message message)
    {
        if (message.Msg == 0x84) message.Result = (IntPtr)(-1);
        else if (message.Msg == 0x21) message.Result = (IntPtr)3;
        else base.WndProc(ref message);
    }

    internal void Hide()
    {
        desired = null;
        installed = null;
        appearedAtMs = null;
        frozen = false;
        alarm.Stop();
        if (Handle != IntPtr.Zero && Win32.IsWindowVisible(Handle))
            Win32.ShowWindowAsync(Handle, 0);
        bands?.Dispose();
        bands = null;
    }

    internal void Layout(BorderGrid? grid, bool animated)
    {
        if (grid is not { } next)
        {
            Hide();
            return;
        }
        if (closed || unavailable)
            return;
        if (!animated && appearedAtMs != null)
        {
            appearedAtMs = null;
            periodicMs = 0;
            if (desired == next)
            {
                Schedule();
                return;
            }
        }
        if (desired == next)
            return;
        if (desired == null)
        {
            if (bands == null)
            {
                try
                {
                    bands = BorderLighting.Attach(Handle);
                }
                catch (Exception error)
                {
                    Animator.Report("NATIVE_BORDER", error);
                    DisableLighting();
                    return;
                }
                if (bands == null)
                {
                    DisableLighting();
                    return;
                }
            }
            if (animated)
            {
                appearedAtMs = clock.ElapsedMilliseconds;
                periodicMs = appearedAtMs.Value;
                installed = null;
            }
            else
            {
                appearedAtMs = null;
                periodicMs = 0;
            }
        }
        else if (desired.Value.Paused != next.Paused)
        {
            // Palette switches between running and paused snap immediately without waiting for resize throttling.
            periodicMs = 0;
        }
        desired = next;
        settleMs = clock.ElapsedMilliseconds + 45;
        bands?.Place(next, installed);
        Schedule();
    }

    private void Schedule()
    {
        if (closed || unavailable || frozen || baking || bands is not { } active || desired is not { } grid)
            return;
        if (appearedAtMs == null && installed == grid)
            return;
        long now = clock.ElapsedMilliseconds;
        long due = appearedAtMs == null ? Math.Min(periodicMs, settleMs) : periodicMs;
        if (due > now)
        {
            alarm.Interval = TimeSpan.FromMilliseconds(Math.Max(1, due - now));
            alarm.Start();
            return;
        }
        alarm.Stop();
        float seconds = BorderLighting.Entrance;
        if (appearedAtMs is { } start)
        {
            double elapsed = (now - start) / 1000.0;
            if (elapsed < BorderLighting.Entrance) seconds = (float)elapsed;
            else appearedAtMs = null;
        }
        var frame = appearedAtMs == null ? grid : grid.Banded(96);
        periodicMs = now + (appearedAtMs == null ? 100 : 16);
        baking = true;
        _ = BakeAsync(active, frame, seconds);
    }

    private async Task BakeAsync(BorderBands target, BorderGrid frame, float seconds)
    {
        try
        {
            bool rendered = await Task.Run(() => target.Render(frame, seconds)).ConfigureAwait(false);
            await dispatcher.InvokeAsync(() =>
            {
                baking = false;
                if (bands != target)
                {
                    // Hidden and shown again while this frame rendered: its bands are gone, so draw the new ones.
                    Schedule();
                    return;
                }
                if (closed || unavailable || desired is not { } latest)
                    return;
                if (!rendered)
                {
                    DisableLighting();
                    return;
                }
                if (latest == installed && latest != frame)
                {
                    Schedule();
                    return;
                }
                if (!target.PresentAndPlace(latest, frame))
                {
                    DisableLighting();
                    return;
                }
                installed = frame;
                Schedule();
            }, DispatcherPriority.Render);
        }
        catch (Exception error)
        {
            Animator.Report("NATIVE_BORDER", error);
            await dispatcher.InvokeAsync(DisableLighting);
        }
    }

    private void DisableLighting()
    {
        unavailable = true;
        Hide();
    }

    public void Dispose()
    {
        if (closed) return;
        closed = true;
        Hide();
        if (Handle != IntPtr.Zero) DestroyHandle();
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetLayeredWindowAttributes(nint hwnd, uint key, byte alpha, uint flags);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowDisplayAffinity(nint hwnd, uint flags);
}
