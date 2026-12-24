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
    private long? appearedAtMs, blendStartedMs;
    private float blendFrom, blendTarget, installedBlend;
    private double blendDuration = BorderLighting.PaletteTransition;
    private long periodicMs, settleMs;
    private bool baking, unavailable, closed, frozen;
    private byte alpha = 255;

    private float CurrentBlend(long nowMs)
    {
        if (blendStartedMs is not { } start) return blendTarget;
        double elapsed = (nowMs - start) / 1000.0;
        if (elapsed >= blendDuration) return blendTarget;
        double u = Math.Max(0, elapsed / blendDuration);
        double eased = u * u * (3 - 2 * u);
        return blendFrom + (blendTarget - blendFrom) * (float)eased;
    }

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
        blendStartedMs = null;
        blendFrom = 0;
        blendTarget = 0;
        installedBlend = 0;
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
        if (!animated && (appearedAtMs != null || blendStartedMs != null))
        {
            appearedAtMs = null;
            blendFrom = blendTarget;
            blendStartedMs = null;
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
            float initial = next.Paused ? 1f : 0f;
            blendFrom = initial;
            blendTarget = initial;
            blendStartedMs = null;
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
            float nextTarget = next.Paused ? 1f : 0f;
            if (animated)
            {
                long now = clock.ElapsedMilliseconds;
                blendFrom = CurrentBlend(now);
                blendTarget = nextTarget;
                blendDuration = Math.Max(0.01, BorderLighting.PaletteTransition * Math.Abs(blendTarget - blendFrom));
                blendStartedMs = now;
            }
            else
            {
                blendFrom = nextTarget;
                blendTarget = nextTarget;
                blendStartedMs = null;
            }
            // Start palette transitions immediately without waiting for resize throttling.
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
        bool animating = appearedAtMs != null || blendStartedMs != null;
        if (!animating && installed == grid && installedBlend == blendTarget)
            return;
        long now = clock.ElapsedMilliseconds;
        long due = animating ? periodicMs : Math.Min(periodicMs, settleMs);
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
        float blend = blendTarget;
        if (blendStartedMs is { } blendStart)
        {
            double elapsed = (now - blendStart) / 1000.0;
            if (elapsed < blendDuration)
            {
                double u = Math.Max(0, elapsed / blendDuration);
                double eased = u * u * (3 - 2 * u);
                blend = blendFrom + (blendTarget - blendFrom) * (float)eased;
            }
            else
            {
                blendStartedMs = null;
                blendFrom = blendTarget;
            }
        }
        var frame = appearedAtMs == null ? grid : grid.Banded(96);
        bool stillAnimating = appearedAtMs != null || blendStartedMs != null;
        periodicMs = now + (stillAnimating ? 16 : 100);
        baking = true;
        _ = BakeAsync(active, frame, seconds, blend);
    }

    private async Task BakeAsync(BorderBands target, BorderGrid frame, float seconds, float blend)
    {
        try
        {
            bool rendered = await Task.Run(() => target.Render(frame, seconds, blend)).ConfigureAwait(false);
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
                if (latest == installed && installedBlend == blendTarget && (latest != frame || blend != installedBlend))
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
                installedBlend = blend;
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
