using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Interop;
using System.Windows.Threading;
using Point = System.Windows.Point;

namespace DeepSeek.Cua.Animations;

/// Per-target non-activating, click-through feedback: DirectComposition border plus lazy WPF virtual pointer.
internal sealed class WindowFeedback
{
    private sealed class Surface : IDisposable
    {
        internal readonly TargetWindow Target;
        internal readonly WindowBorder Border = new();
        /// The owners of the border and of the pointer, and the fade of each after its last owner leaves.
        internal readonly Presence Lit = new(), Pointed = new();
        internal readonly HintPresence Hinted = new();
        /// Owners whose pointer action has not finished; `FinishedInput` starts the stay of their pointer.
        internal readonly HashSet<string> Acting = [];
        internal HwndSource? HintSource;
        internal WindowHint? Hint;
        internal WindowHint.State HintState = WindowHint.State.Automating;
        internal HwndSource? PointerSource;
        internal string? PointerOwner;
        internal Motion? LastMotion;
        internal bool Watched;
        internal Canvas? PointerRoot;
        internal FeedbackPointer? Pointer;
        /// Seconds on the feedback clock at which the latest pointer action dispatched its input, whether it
        /// pressed, and the seconds from dispatch until its release starts (a click's hold or a drag's slide).
        internal double HoldEnd;
        internal bool Pressed;
        internal double ReleaseDelay;
        internal double Scale = 1;
        private readonly Action onHintSwap;
        private Win32.Rect? previousBorderRect, previousHintRect, previousPointerRect;
        internal FeedbackPointer? PlacedPointer => previousPointerRect.HasValue ? Pointer : null;
        private bool disposed;

        internal Surface(TargetWindow target, Action onHintSwap)
        {
            Target = target;
            this.onHintSwap = onHintSwap;
        }

        /// The hint pill, created on first use; null once the surface is disposed.
        internal WindowHint? EnsureHint()
        {
            if (disposed) return null;
            if (Hint != null && HintSource != null) return Hint;
            Hint = new WindowHint(onHintSwap);
            HintSource = new HwndSource(
                new HwndSourceParameters("DSH window hint")
                {
                    WindowStyle = unchecked((int)0x80000000),
                    ExtendedWindowStyle = 0x08000000 | 0x80 | 0x20,
                    UsesPerPixelOpacity = true,
                    Width = 1,
                    Height = 1,
                });
            HintSource.AddHook(Hook);
            HintSource.RootVisual = Hint;
            if (!SetWindowDisplayAffinity(HintSource.Handle, 0x11))
                Animator.Report("NATIVE_FEEDBACK_CAPTURE", new Win32Exception());
            previousHintRect = null;
            return Hint;
        }

        /// Hides the hint window without disposing it; the next layout places it again.
        private void HideHint()
        {
            Hint?.Hide();
            if (HintSource != null && Win32.IsWindowVisible(HintSource.Handle))
                Win32.ShowWindowAsync(HintSource.Handle, 0);
            previousHintRect = null;
        }

        private void CloseHint()
        {
            if (HintSource == null) return;
            Hint?.Hide();
            HintSource.Dispose();
            HintSource = null;
            Hint = null;
            previousHintRect = null;
        }

        /// The pointer, created on first use; null once the surface is disposed, which would never close a new one.
        internal FeedbackPointer? EnsurePointer()
        {
            if (disposed) return null;
            if (Pointer != null && PointerSource != null) return Pointer;
            PointerRoot = new Canvas { IsHitTestVisible = false };
            Pointer = new FeedbackPointer();
            PointerRoot.Children.Add(Pointer);
            PointerSource = new HwndSource(
                new HwndSourceParameters("DSH window pointer")
                {
                    WindowStyle = unchecked((int)0x80000000),
                    ExtendedWindowStyle = 0x08000000 | 0x80 | 0x20,
                    UsesPerPixelOpacity = true,
                    Width = 1,
                    Height = 1,
                });
            PointerSource.AddHook(Hook);
            PointerSource.RootVisual = PointerRoot;
            if (!SetWindowDisplayAffinity(PointerSource.Handle, 0x11))
                Animator.Report("NATIVE_FEEDBACK_CAPTURE", new Win32Exception());
            previousPointerRect = null;
            return Pointer;
        }

        internal Panel? Placement(nint? document)
        {
            if (LastMotion is not { } pointer || previousPointerRect is not { } frame) return null;
            if (document is not { } parent) return new Panel(pointer, null);
            if (!new TargetWindow(parent, Target.ProcessId).TryBounds(out var bounds)) return null;
            return new Panel(pointer, new Region(frame.Left - bounds.Left, frame.Top - bounds.Top, frame.Width, frame.Height));
        }

        private void ClosePointer()
        {
            if (PointerSource == null) return;
            Pointer?.Show(false, false);
            PointerSource.Dispose();
            PointerSource = null;
            LastMotion = null;
            PointerRoot = null;
            Pointer = null;
            previousPointerRect = null;
        }

        private static nint Hook(nint hwnd, int message, nint wParam, nint lParam, ref bool handled)
        {
            if (message == 0x84 || message == 0x21)
            {
                handled = true;
                return message == 0x84 ? -1 : 3;
            }
            return 0;
        }

        private static void PlaceAbove(nint overlay, nint anchor, bool top, Win32.Rect r, ref Win32.Rect? previous)
        {
            if (overlay == 0) return;
            if (((Win32.GetWindowLongPtr(overlay, -20) & 8) != 0) != top)
                SetWindowPos(overlay, top ? -1 : -2, 0, 0, 0, 0, 0x213);
            var above = GetWindow(anchor, 3);
            if (above != overlay || !r.Equals(previous) || !Win32.IsWindowVisible(overlay))
            {
                var after = above;
                if (!top && above != 0 && (Win32.GetWindowLongPtr(above, -20) & 8) != 0)
                    after = 0;
                if (top && above == 0)
                    after = -1;
                SetWindowPos(overlay, after, r.Left, r.Top, r.Width, r.Height,
                             0x250u | (above == overlay ? 4u : 0));
                previous = r;
            }
        }

        /// Draws what the owners keep at `now`. Returns false once both drawings are gone.
        internal bool Update(long now, bool animated, Func<Presence, WindowHint.State> resolveHint)
        {
            var h = Target.Handle;
            var hasBounds = Target.TryBounds(out var r);
            var scale = hasBounds ? Win32.DisplayScale(h) : 0;
            var drawable = r.CanShowFeedback(scale);
            // Only a drawing on screen fades; one whose window has left is gone with it.
            var lit = Lit.At(now, animated && drawable);
            var pointed = Pointed.At(now, animated && drawable);
            if (lit.Stage == Stage.Gone && pointed.Stage == Stage.Gone)
                return false;
            var borderVisible = lit.Stage != Stage.Gone && Border.IsAvailable;
            if (lit.Stage == Stage.Shown)
                HintState = resolveHint(Lit);
            var (hinted, enterHint) = Hinted.At(borderVisible ? lit : Phase.Gone, HintState.Paused, now, animated && drawable);
            if (!drawable)
            {
                Border.Hide();
                if (lit.Stage == Stage.Gone)
                    HintState = WindowHint.State.Automating;
                HideHint();
                Pointer?.Show(false, false);
                if (PointerSource != null && Win32.IsWindowVisible(PointerSource.Handle))
                    Win32.ShowWindowAsync(PointerSource.Handle, 0);
                previousBorderRect = null;
                previousPointerRect = null;
                return true;
            }
            Scale = scale;
            var top = (Win32.GetWindowLongPtr(h, -20) & 8) != 0;
            double logicalWidth = r.Width / Scale;
            double logicalHeight = r.Height / Scale;

            if (lit.Stage != Stage.Gone && Border.IsAvailable)
            {
                PlaceAbove(Border.Handle, h, top, r, ref previousBorderRect);
                var radius = 0;
                if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000) && !IsZoomed(h))
                {
                    var monitor = System.Windows.Forms.Screen.FromHandle(h).Bounds;
                    if (monitor.Left != r.Left || monitor.Top != r.Top || monitor.Width != r.Width ||
                        monitor.Height != r.Height)
                    {
                        _ = Win32.DwmGetWindowAttribute(h, 33, out int preference, 4);
                        radius = preference switch
                        {
                            1 => 0,
                            3 => 4,
                            _ => 8,
                        };
                    }
                }
                var clampedRadius = Math.Min(radius, Math.Min(logicalWidth, logicalHeight) / 2);
                // A fading border keeps the frame it shows, and a border lit again during its fade continues from it.
                Border.Frozen = lit.Stage == Stage.Fading;
                Border.Layout(new BorderGrid(r.Width, r.Height, Scale, clampedRadius, Paused: HintState.Paused), animated);
                Border.Opacity = lit.Opacity;
                if (hinted.Stage != Stage.Gone
                    && WindowHint.VariantFor(logicalWidth, logicalHeight, clampedRadius) is { } variant
                    && EnsureHint() is { } hint && HintSource != null)
                {
                    var textWidth = hint.SetState(HintState.Text, HintState.ShortText, HintState.Paused, variant, animated);
                    if (WindowHint.Placement(logicalWidth, logicalHeight, clampedRadius, textWidth) is { } pillBox)
                    {
                        hint.Layout(pillBox.Width, animated, playEntrance: enterHint);
                        hint.Opacity = hinted.Opacity;
                        var hintRect = WindowHint.HostBounds(r, Scale, pillBox);
                        PlaceAbove(HintSource.Handle, Border.Handle, top, hintRect, ref previousHintRect);
                    }
                    else
                    {
                        HideHint();
                    }
                }
                else
                {
                    HideHint();
                }
            }
            else
            {
                Border.Layout(null, false);
                HintState = WindowHint.State.Automating;
                HideHint();
                previousBorderRect = null;
            }

            if (pointed.Stage != Stage.Gone)
            {
                EnsurePointer()?.Show(true, animated && !Watched);
                if (PointerRoot != null && PointerSource != null)
                {
                    PointerRoot.Width = logicalWidth;
                    PointerRoot.Height = logicalHeight;
                    PointerRoot.Opacity = pointed.Opacity;
                    nint anchor = h;
                    if (HintSource != null && Win32.IsWindowVisible(HintSource.Handle))
                        anchor = HintSource.Handle;
                    else if (lit.Stage != Stage.Gone && Border.IsAvailable && Win32.IsWindowVisible(Border.Handle))
                        anchor = Border.Handle;
                    PlaceAbove(PointerSource.Handle, anchor, top, r, ref previousPointerRect);
                }
            }
            else
            {
                ClosePointer();
            }
            return true;
        }

        public void Dispose()
        {
            disposed = true;
            ClosePointer();
            CloseHint();
            Border.Dispose();
        }
    }

    internal sealed record Region(int X, int Y, int Width, int Height);
    // Coordinates are physical window pixels, before the WPF display scale conversion.
    internal sealed record Motion(long Sequence, long StartedAt, double FromX, double FromY, double X, double Y,
        double ToX, double ToY, double TravelMs, int DragMs, int Clicks, int HoldMs, bool ReducedMotion);
    internal sealed record Panel(Motion Cursor, Region? Rect);
    private sealed record Subscription(string Owner, nint Target, nint? Document)
    {
        internal Panel? Announced;
    }

    private readonly record struct HintOverride(string Text, string? ShortText, bool Paused);

    private readonly Dictionary<long, Subscription> watches = [];
    private readonly Action<long, Panel?> publish;
    private readonly Dictionary<nint, Surface> surfaces = [];
    private readonly Dictionary<string, HintOverride> ownerHints = [];
    private string? defaultHint;
    private string? defaultShortHint;

    internal void Watch(long id, string owner, nint target, nint? document)
    {
        watches[id] = new Subscription(owner, target, document);
        PublishPointers();
    }

    internal void Unwatch(long id)
    {
        watches.Remove(id);
        PublishPointers();
    }

    private void PublishPointers()
    {
        foreach (var pair in surfaces)
        {
            var target = pair.Key;
            var surface = pair.Value;
            var watched = watches.Values.Any(w => w.Target == target && w.Owner == surface.PointerOwner);
            if (surface.Watched != watched)
            {
                surface.Watched = watched;
                surface.PlacedPointer?.Show(true, Animated && !watched);
            }
            foreach (var watch in watches)
                if (watch.Value.Target == target)
                    Notify(watch.Key, watch.Value, watch.Value.Owner == surface.PointerOwner
                        ? surface.Placement(watch.Value.Document) : null);
        }
        foreach (var watch in watches)
            if (!surfaces.ContainsKey(watch.Value.Target)) Notify(watch.Key, watch.Value, null);
    }

    private void Notify(long id, Subscription watch, Panel? panel)
    {
        if (watch.Announced == panel) return;
        watch.Announced = panel;
        publish(id, panel);
    }
    // Scope object events to the followed processes so unrelated cursor moves do not wake this STA.
    private readonly Dictionary<uint, nint[]> hooks = [];
    private readonly Stopwatch clock = Stopwatch.StartNew();
    private readonly Dispatcher ui = Dispatcher.CurrentDispatcher;
    private readonly DispatcherTimer watch = new();
    private long scheduled = long.MaxValue;
    private readonly WinEvent listener;
    private int pending;
    private bool reducedMotion;

    private bool Animated => !reducedMotion && SystemParameters.ClientAreaAnimation;

    internal void Configure(bool reducedMotion, string? defaultHint = null, string? defaultShortHint = null)
    {
        var nextDefault = defaultHint ?? this.defaultHint;
        var nextShort = defaultShortHint ?? this.defaultShortHint;
        if (this.reducedMotion == reducedMotion && this.defaultHint == nextDefault && this.defaultShortHint == nextShort)
            return;
        this.reducedMotion = reducedMotion;
        this.defaultHint = nextDefault;
        this.defaultShortHint = nextShort;
        Refresh();
    }

    internal void SetHint(string owner, string? text, string? shortText = null, bool paused = false)
    {
        var now = clock.ElapsedMilliseconds;
        var wasPaused = ownerHints.TryGetValue(owner, out var previous) && previous.Paused;
        var normalized = string.IsNullOrEmpty(text) ? null : text;
        var normalizedShort = shortText is { Length: > 0 } shortValue ? shortValue : null;
        var isPaused = normalized is not null && paused;
        if (normalized is null)
        {
            if (!ownerHints.Remove(owner)) return;
        }
        else
        {
            var next = new HintOverride(normalized!, normalizedShort, paused);
            if (ownerHints.TryGetValue(owner, out var current) && current == next) return;
            ownerHints[owner] = next;
        }
        if (isPaused && !wasPaused)
            foreach (var surface in surfaces.Values) surface.Lit.Pause(owner, now);
        else if (!isPaused && wasPaused)
            foreach (var surface in surfaces.Values) surface.Lit.Resume(owner, now);
        Refresh();
    }

    private WindowHint.State ResolveHint(Presence lit)
    {
        // Any active running owner keeps the window in the running state; paused shows only when all owners are paused.
        if (lit.HasRunningOwners)
            return new WindowHint.State(defaultHint, defaultShortHint, false);
        string? selectedOwner = null;
        HintOverride? selected = null;
        foreach (var owner in lit.ActiveOwners)
        {
            if (!ownerHints.TryGetValue(owner, out var entry)) continue;
            if (selectedOwner is null || string.CompareOrdinal(owner, selectedOwner) < 0)
            {
                selectedOwner = owner;
                selected = entry;
            }
        }
        return selected is { } found
            ? new WindowHint.State(found.Text, found.ShortText, found.Paused)
            : new WindowHint.State(defaultHint, defaultShortHint, false);
    }

    internal WindowFeedback(Action<long, Panel?> publish)
    {
        this.publish = publish;
        watch.Tick += (_, _) =>
        {
            watch.Stop();
            scheduled = long.MaxValue;
            Refresh();
        };
        listener = (_, kind, handle, obj, child, _, _) =>
        {
            if (obj != 0 || child != 0 || (!surfaces.ContainsKey(handle) && !watches.Values.Any(w => w.Document == handle)))
                return;
            if (kind == 0x8001 && surfaces.Remove(handle, out var old))
                old.Dispose();
            Invalidate();
        };
        SystemParameters.StaticPropertyChanged += (_, change) =>
        {
            if (change.PropertyName == nameof(SystemParameters.ClientAreaAnimation))
                Invalidate();
        };
    }

    private void Invalidate()
    {
        if (Interlocked.Exchange(ref pending, 1) == 0)
            ui.BeginInvoke(new Action(() =>
            {
                Interlocked.Exchange(ref pending, 0);
                Refresh();
            }));
    }

    private Surface? SurfaceFor(TargetWindow target)
    {
        if (surfaces.TryGetValue(target.Handle, out var existing))
        {
            if (existing.Target.ProcessId == target.ProcessId)
                return existing;
            existing.Dispose();
            surfaces.Remove(target.Handle);
            Invalidate();
        }
        if (!hooks.ContainsKey(target.ProcessId))
        {
            nint Track(uint first, uint last)
            {
                var hook = SetWinEventHook(first, last, 0, listener, target.ProcessId, 0, 2);
                if (hook == 0)
                    Animator.Diagnostic($"NATIVE_TRACKING_HOOK: SetWinEventHook failed for events 0x{first:X4}-0x{last:X4}");
                return hook;
            }
            nint[] handles =
            [
                Track(0x8001, 0x800B), // Destroy through location change
                Track(0x8017, 0x8018), // Cloak and uncloak
                Track(0x0016, 0x0017), // Minimize and restore
                Track(0x0003, 0x0003), // Foreground
            ];
            if (handles.Contains(0))
            {
                foreach (var hook in handles)
                    if (hook != 0) UnhookWinEvent(hook);
                return null;
            }
            hooks.Add(target.ProcessId, handles);
        }
        var result = new Surface(target, Refresh);
        surfaces.Add(target.Handle, result);
        return result;
    }

    /// Arm one wake-up for the earliest change across all windows. Window events update geometry separately.
    private void Schedule()
    {
        PublishPointers();
        var now = clock.ElapsedMilliseconds;
        var next = long.MaxValue;
        foreach (var s in surfaces.Values)
            next = Math.Min(next, Math.Min(s.Lit.NextUpdate(now), Math.Min(s.Hinted.NextUpdate(now), s.Pointed.NextUpdate(now))));
        if (next == scheduled)
            return;
        watch.Stop();
        scheduled = next;
        if (next == long.MaxValue)
            return;
        watch.Interval = TimeSpan.FromMilliseconds(Math.Max(1, next - now));
        watch.Start();
    }

    /// Milliseconds a border stays after the operation that lit it, and a pointer after its action; each then fades.
    private const long GlowMs = 60_000, StayMs = 30_000;

    internal void Light(TargetWindow target, string owner)
    {
        if (!target.IsCurrent)
            return;
        var now = clock.ElapsedMilliseconds;
        var s = SurfaceFor(target);
        if (s == null) return;
        s.Lit.Hold(owner, now + GlowMs);
        if (ownerHints.TryGetValue(owner, out var active) && active.Paused)
            s.Lit.Pause(owner, now);
        s.Update(now, Animated, ResolveHint);
        Schedule();
    }

    private void Refresh()
    {
        var now = clock.ElapsedMilliseconds;
        foreach (var item in surfaces.ToArray())
        {
            var s = item.Value;
            if (!s.Target.IsCurrent || !s.Update(now, Animated, ResolveHint))
            {
                s.Dispose();
                surfaces.Remove(item.Key);
            }
        }
        foreach (var pid in hooks.Keys.Where(id => surfaces.Values.All(s => s.Target.ProcessId != id)).ToArray())
        {
            foreach (var hook in hooks[pid]) UnhookWinEvent(hook);
            hooks.Remove(pid);
        }
        Schedule();
    }

    internal void FinishedInput(string owner)
    {
        var changed = false;
        foreach (var surface in surfaces.Values)
        {
            if (!surface.Acting.Remove(owner)) continue;
            surface.Pointed.Hold(owner, clock.ElapsedMilliseconds + StayMs);
            changed = true;
        }
        // The settled window may already be gone, in which case Light will not run.
        if (changed) Schedule();
    }

    /// The owner's borders and pointers fade out, unless another owner keeps them.
    internal void Clear(string owner)
    {
        ownerHints.Remove(owner);
        foreach (var s in surfaces.Values)
        {
            if (s.PointerOwner == owner) s.PointerOwner = null;
            s.Lit.Release(owner);
            s.Acting.Remove(owner);
            s.Pointed.Release(owner);
        }
        Refresh();
    }

    private Task<T> Invoke<T>(Func<T> work, CancellationToken token) =>
        ui.InvokeAsync(work, DispatcherPriority.Normal, token).Task;

    private Task Invoke(Action work, CancellationToken token) => ui.InvokeAsync(work, DispatcherPriority.Normal, token).Task;

    /// Plays `cue` over `target` and returns when the input that the cue stands for should be posted. The pointer
    /// stays until `FinishedInput` or `Clear` for `owner`. Call from any thread; a cancelled `token` throws.
    internal async Task Present(TargetWindow target, string owner, Cue cue, long sequence, CancellationToken token)
    {
        Surface? s = null;
        try
        {
            s = await Invoke(
                () =>
                {
                    if (!target.IsCurrent || !TargetWindow.IsOnScreen(target.Handle))
                        return null;
                    var surface = SurfaceFor(target);
                    if (surface == null) return null;
                    // A pointer that is fading out stays and plays this action from where it rests.
                    if (surface.PointerOwner != owner) surface.LastMotion = null;
                    surface.PointerOwner = owner;
                    surface.Acting.Add(owner);
                    surface.Pointed.Hold(owner, long.MaxValue);
                    surface.Update(clock.ElapsedMilliseconds, Animated, ResolveHint);
                    Schedule();
                    return surface.PlacedPointer != null ? surface : null;
                },
                token);
            if (s == null)
                return;
            var at = new Point(cue.X / s.Scale, cue.Y / s.Scale);
            Point? to = cue.Destination is { } destination
                ? new Point(destination.X / s.Scale, destination.Y / s.Scale)
                : null;
            double? hold = to.HasValue
                ? PointerMotion.Grip + PointerMotion.Duration((to.Value - at).Length, cue.Duration)
                : cue.Count == 1 && cue.Hold > 0 ? cue.Hold / 1000.0 : null;
            void Publish(double travel, bool reducedMotion)
            {
                s.LastMotion = new Motion(sequence, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    s.LastMotion?.ToX ?? cue.X, s.LastMotion?.ToY ?? cue.Y, cue.X, cue.Y,
                    cue.Destination?.X ?? cue.X, cue.Destination?.Y ?? cue.Y,
                    travel * 1000, cue.Duration, cue.Count, cue.Hold, reducedMotion);
                PublishPointers();
            }
            // Reduced motion never holds the input event; a newer action replaces this one's static state.
            var cooldown = await Invoke<double?>(
                () =>
                {
                    if (s.PointerOwner != owner) return null;
                    if (Animated)
                        return PointerMotion.Cooldown(clock.Elapsed.TotalSeconds - s.HoldEnd, s.Pressed, s.ReleaseDelay);
                    s.PlacedPointer?.Still(at, cue.Count > 0, to);
                    Publish(0, true);
                    s.Pressed = false;
                    s.ReleaseDelay = 0;
                    return null;
                },
                token);
            if (cooldown is not { } rest)
                return;
            var next = clock.Elapsed.TotalSeconds;
            async Task Wait(double seconds)
            {
                next += seconds;
                if (next - clock.Elapsed.TotalSeconds is > 0 and var delay)
                    await Task.Delay(TimeSpan.FromSeconds(delay), token);
            }
            // A target can close or shrink below the minimum size during a wait.
            Task<T?> Draw<T>(Func<FeedbackPointer, T> step) where T : struct =>
                Invoke<T?>(() => s.PointerOwner == owner && s.PlacedPointer is { } pointer ? step(pointer) : null, token);
            await Wait(rest);
            if (await Draw(pointer =>
            {
                double duration = pointer.Move(at);
                Publish(duration, false);
                return duration;
            }) is not { } travel)
                return;
            await Wait(travel);
            var elapsed = 0.0;
            async Task Reach(double offset)
            {
                await Wait(offset - elapsed);
                elapsed = offset;
            }
            if (cue.Count > 0 && await Draw(pointer => { pointer.Press(cue.Count, hold); return true; }) == null)
                return;
            foreach (var contact in PointerMotion.Contacts(cue.Count))
            {
                await Reach(contact.At);
                if (await Draw(pointer => { pointer.Ripple(at, contact.Size); return true; }) == null)
                    return;
            }
            var releaseDelay = hold ?? 0;
            if (to is { } end)
            {
                await Reach(PointerMotion.Hold(cue.Count, drag: true));
                var slide = await Draw(pointer =>
                {
                    var seconds = pointer.Move(end, cue.Duration);
                    if (seconds > 0)
                        pointer.Tether(at, end, seconds);
                    return seconds;
                });
                if (slide == null)
                    return;
                releaseDelay = slide.Value;
            }
            else
            {
                await Reach(PointerMotion.Hold(cue.Count));
            }
            await Invoke(
                () =>
                {
                    s.HoldEnd = clock.Elapsed.TotalSeconds;
                    s.Pressed = cue.Count > 0;
                    s.ReleaseDelay = releaseDelay;
                },
                token);
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception e)
        {
            Animator.Report("NATIVE_FEEDBACK_POINTER", e);
        }
        token.ThrowIfCancellationRequested();
    }

    private delegate void WinEvent(nint hook, uint kind, nint hwnd, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")]
    private static extern nint SetWinEventHook(uint first, uint last, nint module, WinEvent callback, uint pid,
                                               uint thread, uint flags);
    [DllImport("user32.dll")]
    private static extern bool UnhookWinEvent(nint hook);
    [DllImport("user32.dll")]
    private static extern bool SetWindowDisplayAffinity(nint hwnd, uint flags);
    [DllImport("user32.dll")]
    private static extern nint GetWindow(nint hwnd, uint direction);
    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(nint hwnd, nint after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")]
    private static extern bool IsZoomed(nint hwnd);
}
