// Global key and pointer injection requires an explicitly foregrounded target.
using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;
using Forms = System.Windows.Forms;

namespace DeepSeek.Cua.Windows;

internal readonly record struct ResolvedKey(Forms.Keys Key, bool Extended, Forms.Keys[] Modifiers);

internal static class Input
{
    private static Forms.Keys Modifier(string name) => name switch
    {
        "shift" => Forms.Keys.ShiftKey, "ctrl" => Forms.Keys.ControlKey, "alt" => Forms.Keys.Menu, "win" => Forms.Keys.LWin,
        "fn" => throw new NativeFailure("UNSUPPORTED", "Fn is typically handled by keyboard firmware rather than exposed as a distinct key in the Windows input layer"),
        _ => throw new NativeFailure("INVALID_ARGUMENT", "Unknown key modifier"),
    };
    private static Win32.Input Keyboard(Forms.Keys key, ushort scan = 0, uint flags = 0) => new()
    { Type = 1, Data = new() { Keyboard = new() { Key = (ushort)key, Scan = scan, Flags = flags, Extra = DesktopActivity.AgentInputTag } } };
    private static Win32.Input Mouse(uint flags, int x = 0, int y = 0, uint data = 0) => new()
    { Type = 0, Data = new() { Mouse = new() { X = x, Y = y, Data = data, Flags = flags, Extra = DesktopActivity.AgentInputTag } } };

    internal static void Send(params Win32.Input[] events) => SendSequence(events);

    private static void SendSequence(Win32.Input[] events, Action<int>? partial = null)
    {
        var dispatched = Win32.SendInput((uint)events.Length, events, Marshal.SizeOf<Win32.Input>());
        if (dispatched == events.Length) return;
        partial?.Invoke((int)dispatched);
        throw new NativeFailure("INPUT_BLOCKED", "Windows did not dispatch all input; privileges or user input may have intervened. Observe before retrying");
    }

    private static void Release(Win32.Input input) => Win32.SendInput(1, [input], Marshal.SizeOf<Win32.Input>());

    private static Forms.Keys[] ModifierKeys(IEnumerable<string> modifiers)
        => modifiers.Select(KeyChord.NormalizeModifier).Select(Modifier).Distinct().ToArray();

    private static void WithModifiers(IEnumerable<Forms.Keys> modifiers, RequestContext context, Action action)
    {
        var keys = modifiers.Distinct().ToArray();
        var attempted = new List<Forms.Keys>();
        try
        {
            foreach (var key in keys)
            {
                context.Check();
                context.HeldInputs.RequireAvailable((ushort)key);
                Send(Keyboard(key, flags: key == Forms.Keys.LWin ? 1u : 0));
                attempted.Add(key);
            }
            action();
        }
        finally { foreach (var key in attempted.AsEnumerable().Reverse()) Release(Keyboard(key, flags: 2u | (key == Forms.Keys.LWin ? 1u : 0))); }
    }

    private static nint KeyboardLayout(nint window) => Win32.GetKeyboardLayout(Win32.GetWindowThreadProcessId(window, out _));

    private static ResolvedKey ResolveKey(string name, nint layout, bool includeModifiers = false)
    {
        var key = name.ToLowerInvariant();
        if (includeModifiers && key is ("shift" or "ctrl" or "control" or "alt" or "win" or "fn"))
            return new ResolvedKey(Modifier(KeyChord.NormalizeModifier(key)), key == "win", []);
        if (key.StartsWith("kp_", StringComparison.Ordinal))
        {
            var keypad = key[3..];
            if (keypad.Length == 1 && char.IsAsciiDigit(keypad[0]))
                return new ResolvedKey((Forms.Keys)((int)Forms.Keys.NumPad0 + keypad[0] - '0'), false, []);
            return keypad switch
            {
                "enter" => new ResolvedKey(Forms.Keys.Enter, true, []),
                "add" or "plus" => new ResolvedKey(Forms.Keys.Add, false, []),
                "subtract" or "minus" => new ResolvedKey(Forms.Keys.Subtract, false, []),
                "multiply" => new ResolvedKey(Forms.Keys.Multiply, false, []),
                "divide" => new ResolvedKey(Forms.Keys.Divide, true, []),
                "decimal" or "period" => new ResolvedKey(Forms.Keys.Decimal, false, []),
                _ => throw new NativeFailure("UNSUPPORTED", "Unknown numeric-keypad key"),
            };
        }
        if (key.Length > 1 && key[0] == 'f' && int.TryParse(key[1..], out var function) && function is >= 1 and <= 24)
            return new ResolvedKey((Forms.Keys)((int)Forms.Keys.F1 + function - 1), false, []);
        Forms.Keys named = key switch
        {
            "enter" or "return" => Forms.Keys.Enter,
            "tab" => Forms.Keys.Tab,
            "escape" or "esc" => Forms.Keys.Escape,
            "backspace" => Forms.Keys.Back,
            "delete" or "forwarddelete" => Forms.Keys.Delete,
            "insert" => Forms.Keys.Insert,
            "home" => Forms.Keys.Home,
            "end" => Forms.Keys.End,
            "pageup" => Forms.Keys.PageUp,
            "pagedown" => Forms.Keys.PageDown,
            "left" or "arrowleft" => Forms.Keys.Left,
            "up" or "arrowup" => Forms.Keys.Up,
            "right" or "arrowright" => Forms.Keys.Right,
            "down" or "arrowdown" => Forms.Keys.Down,
            "space" => Forms.Keys.Space,
            "capslock" => Forms.Keys.CapsLock,
            "numlock" => Forms.Keys.NumLock,
            "scrolllock" => Forms.Keys.Scroll,
            "printscreen" => Forms.Keys.PrintScreen,
            _ => Forms.Keys.None,
        };
        if (named != Forms.Keys.None)
        {
            var code = (int)named;
            return new ResolvedKey(named, code is >= 0x21 and <= 0x2E || named == Forms.Keys.NumLock, []);
        }
        var character = key == "plus" ? '+' : name.Length == 1 ? char.IsAsciiLetter(name[0]) ? char.ToLowerInvariant(name[0]) : name[0] : '\0';
        if (character == '\0') throw new NativeFailure("UNSUPPORTED", "Unknown key name; use typeText for text input");
        var mapped = Win32.VkKeyScanEx(character, layout);
        if (mapped == -1) throw new NativeFailure("UNSUPPORTED", "This character has no key in the target keyboard layout; use typeText");
        var modifiers = new List<Forms.Keys>();
        if ((mapped & 0x100) != 0) modifiers.Add(Forms.Keys.ShiftKey);
        if ((mapped & 0x200) != 0) modifiers.Add(Forms.Keys.ControlKey);
        if ((mapped & 0x400) != 0) modifiers.Add(Forms.Keys.Menu);
        return new ResolvedKey((Forms.Keys)(mapped & 0xFF), false, modifiers.ToArray());
    }

    private static ResolvedKey ResolveChord(string name, string[] modifiers, nint layout)
    {
        var held = KeyChord.ModifiersForPress(name, modifiers).Select(Modifier);
        var key = ResolveKey(name, layout);
        return key with { Modifiers = held.Concat(key.Modifiers).Distinct().ToArray() };
    }

    internal static string HoldKeyName(string name) => name.ToLowerInvariant() switch
    {
        "control" => "ctrl",
        "return" => "enter",
        "esc" => "escape",
        "forwarddelete" => "delete",
        "arrowleft" => "left", "arrowright" => "right", "arrowup" => "up", "arrowdown" => "down",
        "kp_plus" => "kp_add", "kp_minus" => "kp_subtract", "kp_period" => "kp_decimal",
        var key => key,
    };

    private static void UpdateKeyboardState(byte[] state, Forms.Keys key, bool down)
    {
        ReadOnlySpan<Forms.Keys> codes = key switch
        {
            Forms.Keys.ShiftKey => [Forms.Keys.ShiftKey, Forms.Keys.LShiftKey],
            Forms.Keys.ControlKey => [Forms.Keys.ControlKey, Forms.Keys.LControlKey],
            Forms.Keys.Menu => [Forms.Keys.Menu, Forms.Keys.LMenu],
            _ => [key],
        };
        foreach (var code in codes)
            state[(int)code] = (byte)(down ? state[(int)code] | 0x80 : state[(int)code] & 0x7F);
    }

    // Each Resolve method of the keyboard validates one operation and sends nothing. It returns the step that sends
    // the keys, which the caller runs on the same dispatcher.

    internal static Func<bool> ResolveWindowKeyDown(Guid connection, string handle, WindowState window, string name, RequestContext context)
    {
        var target = new HeldInputs.Target(handle, window.Id, window.ProcessId);
        var repeat = context.HeldInputs.ResolveKeyRepeat(connection, target, name, false, context.Cancellation);
        if (repeat is not null) return repeat;
        var key = ResolveKey(name, KeyboardLayout(window.Handle), includeModifiers: true);
        if (key.Modifiers.Length != 0)
            throw new NativeFailure("UNSUPPORTED", "This key requires modifiers in the target keyboard layout; send each modifier and the base key separately");
        var control = (ushort)key.Key;
        context.HeldInputs.RequireKeyDownAvailable(connection, target, control, name, system: false);
        return () =>
        {
            var recipient = WindowInputRecipient(window, context);
            RequireRecipient(window, recipient);
            var parameter = KeyParameter(key.Key, key.Extended, KeyboardLayout(recipient));
            return context.HeldInputs.WindowDown(connection, target, control, name, true,
                WindowKeyEvent(window, recipient, key.Key, parameter, true),
                WindowKeyEvent(window, recipient, key.Key, parameter, false),
                WindowKeyEvent(window, recipient, key.Key, parameter | (1u << 30), true),
                () => DiscardWindowKey(window, recipient, key.Key), context.Cancellation);
        };
    }

    private static bool DiscardWindowKey(WindowState window, nint recipient, Forms.Keys key)
    {
        if (!RecipientGone(window, recipient)) return false;
        window.PressedKeys.Remove(key);
        return true;
    }

    // A later request can run after focus, keyboard layout and the original request's cancellation state changed.
    private static Action WindowKeyEvent(WindowState window, nint recipient, Forms.Keys key, uint parameter, bool down) => () =>
    {
        RequireRecipient(window, recipient);
        WithWindowInputThread(window, CancellationToken.None, (_, _) =>
        {
            PostWindowKey(window, recipient, key, parameter, down);
            return true;
        }, recipient);
    };

    internal static Action ResolvePressWindowKey(WindowState window, string name, string[] modifiers, RequestContext context)
    {
        var key = ResolveChord(name, modifiers, KeyboardLayout(window.Handle));
        return ResolvePressWindowVk(window, key.Key, key.Extended, key.Modifiers, context);
    }

    internal static void PressWindowVk(WindowState window, Forms.Keys key, bool extended, Forms.Keys[] modifiers, RequestContext context) =>
        ResolvePressWindowVk(window, key, extended, modifiers, context)();

    private static Action ResolvePressWindowVk(WindowState window, Forms.Keys key, bool extended, Forms.Keys[] modifiers, RequestContext context)
    {
        var keys = modifiers.Distinct()
            .Select(modifier => (Key: modifier, Extended: modifier == Forms.Keys.LWin))
            .Append((Key: key, Extended: extended)).ToArray();
        foreach (var item in keys)
            if (window.PressedKeys.Contains(item.Key))
                throw new NativeFailure("INPUT_BUSY", "This key or button is already held; release it before a complete action uses it");
        return () => WithWindowInputThread(window, context.Cancellation, (thread, recipient) =>
        {
            var layout = Win32.GetKeyboardLayout(thread);
            var sent = 0;
            try
            {
                foreach (var item in keys)
                {
                    context.Check();
                    PostWindowKey(window, recipient, item.Key, KeyParameter(item.Key, item.Extended, layout), true);
                    sent++;
                }
            }
            finally
            {
                // Cancellation can interrupt a chord between two downs.
                var failures = new List<string>();
                while (sent > 0)
                {
                    var item = keys[--sent];
                    try { PostWindowKey(window, recipient, item.Key, KeyParameter(item.Key, item.Extended, layout), false); }
                    catch (NativeFailure error) { failures.Add(error.Message); }
                    finally { window.PressedKeys.Remove(item.Key); }
                }
                if (failures.Count != 0) throw new NativeFailure("INPUT_CLEANUP_FAILED", string.Join("; ", failures));
            }
            return true;
        });
    }

    private static T WithWindowInputThread<T>(WindowState window, CancellationToken cancellation, Func<uint, nint, T> action,
        nint savedRecipient = 0)
    {
        var targetThread = Win32.GetWindowThreadProcessId(savedRecipient == 0 ? window.Handle : savedRecipient, out _);
        if (targetThread == 0)
            throw new NativeFailure("WINDOW_CHANGED", "The selected window is no longer available; read fresh application state");
        cancellation.ThrowIfCancellationRequested();
        var thread = Win32.GetCurrentThreadId();
        if (!Win32.AttachThreadInput(thread, targetThread, true))
            throw new NativeFailure("UNSUPPORTED", $"Windows could not attach to the target UI thread (Win32 error {Marshal.GetLastWin32Error()}). Possible causes include UWP restrictions, an inactive or different desktop, or a missing input queue");
        try
        {
            if (savedRecipient != 0) return action(targetThread, savedRecipient);
            // SetFocus will fail for minimized window. Send to top level window anyway.
            Win32.SetFocus(window.Handle);
            var info = new Win32.GuiThreadInfo { Size = (uint)Marshal.SizeOf<Win32.GuiThreadInfo>() };
            var recipient = Win32.GetGUIThreadInfo(targetThread, ref info) && info.Focus != 0
                ? info.Focus : window.Handle;
            return action(targetThread, recipient);
        }
        finally
        {
            Win32.AttachThreadInput(thread, targetThread, false);
        }
    }

    private static nint WindowInputRecipient(WindowState window, RequestContext context)
        => WithWindowInputThread(window, context.Cancellation, (_, recipient) => recipient);

    private static uint KeyParameter(Forms.Keys key, bool extended, nint layout)
    {
        var scan = Win32.MapVirtualKeyEx(key, 4, layout);
        var parameter = 1u | ((scan & 0xFF) << 16);
        if (extended || (scan & 0xFF00) == 0xE000) parameter |= 1u << 24;
        return parameter;
    }

    private static void PostWindowKey(WindowState window, nint recipient, Forms.Keys key, uint parameter, bool down)
    {
        var original = ReadKeyboardState();
        var state = (byte[])original.Clone();
        ApplyWindowKeys(window, state);
        UpdateKeyboardState(state, key, down);
        if (!down) parameter |= (1u << 30) | (1u << 31);
        if (!Win32.SetKeyboardState(state))
            throw new NativeFailure("INPUT_BLOCKED", "Windows could not set the recipient's keyboard state");
        if (!Win32.PostMessage(recipient, down ? 0x0100u : 0x0101u, (nuint)(int)key, unchecked((nint)(int)parameter)))
        {
            if (down && !Win32.SetKeyboardState(original))
                throw new NativeFailure("INPUT_CLEANUP_FAILED", "Windows refused the key down and could not restore the keyboard state");
            throw new NativeFailure("INPUT_BLOCKED", "Windows could not post the key event to its recipient");
        }
        if (down) window.PressedKeys.Add(key);
        else window.PressedKeys.Remove(key);
        // Posted messages read the attached keyboard state when the recipient processes them.
        Thread.Sleep(WindowMessageHoldMs);
    }

    private static byte[] ReadKeyboardState()
    {
        var state = new byte[256];
        if (!Win32.GetKeyboardState(state))
            throw new NativeFailure("INPUT_UNAVAILABLE", $"Windows could not read the attached keyboard state (Win32 error {Marshal.GetLastWin32Error()})");
        return state;
    }

    private static void ApplyWindowKeys(WindowState window, byte[] state)
    {
        foreach (var pressed in window.PressedKeys) UpdateKeyboardState(state, pressed, down: true);
    }

    // System keys reach whichever window is in front, so each sending step checks the foreground again when it runs.
    internal static Func<bool> ResolveKeyDown(Guid connection, AppState app, WindowState window, string name, RequestContext context)
    {
        Windows.RequireForeground(app, window, context);
        var target = new HeldInputs.Target(app.Handle, window.Id, window.ProcessId);
        var repeat = context.HeldInputs.ResolveKeyRepeat(connection, target, name, true, context.Cancellation);
        if (repeat is not null) return () =>
        {
            Windows.RequireForeground(app, window, context);
            return repeat();
        };
        var key = ResolveKey(name, KeyboardLayout(Win32.GetForegroundWindow()), includeModifiers: true);
        if (key.Modifiers.Length != 0)
            throw new NativeFailure("UNSUPPORTED", "This key requires modifiers in the target keyboard layout; send each modifier and the base key separately");
        var flags = key.Extended ? 1u : 0;
        context.HeldInputs.RequireKeyDownAvailable(connection, target, (ushort)key.Key, name);
        return () =>
        {
            Windows.RequireForeground(app, window, context);
            context.Check();
            return context.HeldInputs.Down(connection, target,
                (ushort)key.Key, name, Keyboard(key.Key, flags: flags), Keyboard(key.Key, flags: flags | 2), context.Cancellation);
        };
    }

    internal static Action ResolvePress(AppState app, WindowState window, string key, string[] modifiers, RequestContext context)
    {
        Windows.RequireForeground(app, window, context);
        var resolved = ResolveChord(key, modifiers, KeyboardLayout(Win32.GetForegroundWindow()));
        return () =>
        {
            context.Check();
            WithModifiers(resolved.Modifiers, context, () =>
            {
                Windows.RequireForeground(app, window, context);
                context.HeldInputs.RequireAvailable((ushort)resolved.Key);
                var flags = resolved.Extended ? 1u : 0;
                SendSequence([Keyboard(resolved.Key, flags: flags), Keyboard(resolved.Key, flags: flags | 2)],
                    accepted => { if (accepted == 1) Release(Keyboard(resolved.Key, flags: flags | 2)); });
            });
        };
    }

    // Characters are posted to the window, which need not be in front. The step calls posted after each character.
    internal static Func<Task> ResolveType(AppState app, WindowState window, string text, RequestContext context, Action posted)
    {
        if (text.Contains('\0')) throw new NativeFailure("INVALID_ARGUMENT", "Text input cannot contain NUL");
        window.RequireCurrent(app, context);
        return async () =>
        {
            nint recipient = 0;
            for (var index = 0; index < text.Length; index++)
            {
                var character = text[index];
                if (recipient == 0)
                    recipient = await context.Sta.Invoke(_ => WindowInputRecipient(window, context), context.Cancellation);
                context.Check();
                Win32.PostMessage(recipient, 0x0102u, (nuint)(ushort)character, (nint)1);
                posted();
                if (context.Config.TextEventIntervalMs > 0)
                    await Task.Delay(TimeSpan.FromMilliseconds(context.Config.TextEventIntervalMs * 2), context.Cancellation);
            }
        };
    }

    private static Win32.Input Move(Win32.Point point)
    {
        int left = Win32.GetSystemMetrics(Win32.SM_XVIRTUALSCREEN), top = Win32.GetSystemMetrics(Win32.SM_YVIRTUALSCREEN);
        int width = Win32.GetSystemMetrics(Win32.SM_CXVIRTUALSCREEN), height = Win32.GetSystemMetrics(Win32.SM_CYVIRTUALSCREEN);
        if (width <= 1 || height <= 1) throw new NativeFailure("SESSION_LOCKED", "The virtual desktop has no usable bounds");
        return Mouse(0x8000 | 0x4000 | 0x0001,
            (int)Math.Round((point.X - left) * 65535d / (width - 1)), (int)Math.Round((point.Y - top) * 65535d / (height - 1)));
    }

    private static (ushort Control, uint Down, uint Up) Button(string button) => button switch
    {
        "left" => (1, 0x0002, 0x0004), "right" => (2, 0x0008, 0x0010), "middle" => (4, 0x0020, 0x0040),
        _ => throw new NativeFailure("INVALID_ARGUMENT", "Unknown mouse button"),
    };

    private static void Hit(AppState app, WindowState window, Win32.Point point, RequestContext context)
    {
        Windows.RequireForeground(app, window, context);
        if (Win32.GetAncestor(Win32.WindowFromPoint(point), 2) != window.Handle)
            throw new NativeFailure("WINDOW_OBSCURED", "Another window covers the target coordinate; restore or raise the selected window and observe again");
    }

    private static (uint Mask, uint Down, uint Up, uint DoubleClick) WindowMouseButton(string button) => button switch
    {
        "left" => (Win32.MK_LBUTTON, 0x0201, 0x0202, 0x0203),
        "right" => (Win32.MK_RBUTTON, 0x0204, 0x0205, 0x0206),
        "middle" => (Win32.MK_MBUTTON, 0x0207, 0x0208, 0x0209),
        _ => throw new NativeFailure("INVALID_ARGUMENT", "Unknown mouse button"),
    };

    private static Win32.Point MouseClientPoint(nint recipient, Win32.Point screen)
    {
        if (!Win32.ScreenToClient(recipient, ref screen))
            throw new NativeFailure("WINDOW_CHANGED", "The mouse recipient coordinates are unavailable; read fresh application state");
        return screen;
    }

    private static nint MouseRecipient(WindowState window, Win32.Point screen, RequestContext context)
    {
        var recipient = window.Handle;
        while (true)
        {
            context.Check();
            var point = MouseClientPoint(recipient, screen);
            var child = Win32.ChildWindowFromPointEx(recipient, point,
                Win32.CWP_SKIPINVISIBLE | Win32.CWP_SKIPDISABLED | Win32.CWP_SKIPTRANSPARENT);
            if (child == 0)
                throw new NativeFailure("UNSUPPORTED", "Background mouse input requires a point inside the window client area");
            if (child == recipient) return recipient;
            recipient = child;
        }
    }

    private const int WindowMessageHoldMs = 50;

    // A geometry or message-post failure alone does not establish that the original window is gone.
    private static bool RecipientGone(WindowState window, nint recipient) =>
        !Win32.IsWindow(window.Handle) || !Win32.IsWindow(recipient)
        || (Win32.GetWindowThreadProcessId(window.Handle, out var pid) != 0 && pid != window.ProcessId);

    private static void RequireRecipient(WindowState window, nint recipient)
    {
        if (!window.IsCurrent || !Win32.IsWindow(recipient)
            || recipient != window.Handle && !Win32.IsChild(window.Handle, recipient))
            throw new NativeFailure("WINDOW_CHANGED", "The remembered input recipient is no longer part of the selected window");
    }

    private static Win32.Point WindowMousePoint(WindowState window, nint recipient, Win32.Point screen)
    {
        RequireRecipient(window, recipient);
        var point = MouseClientPoint(recipient, screen);
        if (point.X is < short.MinValue or > short.MaxValue || point.Y is < short.MinValue or > short.MaxValue)
            throw new NativeFailure("INVALID_ARGUMENT", "The mouse position exceeds the window message coordinate range");
        return point;
    }

    private static void PostWindowMouse(WindowState window, nint recipient, uint message, uint buttons,
        Win32.Point screen, int delayMs, CancellationToken cancellation, Action? pressedDown = null)
    {
        cancellation.ThrowIfCancellationRequested();
        var point = WindowMousePoint(window, recipient, screen);
        var parameter = unchecked((nint)((point.Y << 16) | (point.X & 0xFFFF)));
        var flags = buttons;
        if (window.PressedKeys.Contains(Forms.Keys.ShiftKey)) flags |= Win32.MK_SHIFT;
        if (window.PressedKeys.Contains(Forms.Keys.ControlKey)) flags |= Win32.MK_CONTROL;
        var thread = Win32.GetCurrentThreadId();
        uint attachedThread = 0;
        if (window.PressedKeys.Count != 0)
        {
            var targetThread = Win32.GetWindowThreadProcessId(recipient, out _);
            if (targetThread == 0)
                throw new NativeFailure("WINDOW_CHANGED", "The mouse recipient is no longer available; read fresh application state");
            if (!Win32.AttachThreadInput(thread, targetThread, true))
                throw new NativeFailure("UNSUPPORTED", $"Windows could not attach to the target UI thread (Win32 error {Marshal.GetLastWin32Error()}). Possible causes include UWP restrictions, an inactive or different desktop, or a missing input queue");
            attachedThread = targetThread;
        }
        try
        {
            if (attachedThread != 0)
            {
                // Only keyboard modifiers belong in the attached keyboard state. Mouse buttons travel in wParam.
                var state = ReadKeyboardState();
                ApplyWindowKeys(window, state);
                if (!Win32.SetKeyboardState(state))
                    throw new NativeFailure("INPUT_BLOCKED", "Windows could not set the recipient's keyboard state");
            }
            if (!Win32.PostMessage(recipient, message, flags, parameter))
                throw new NativeFailure("INPUT_BLOCKED", "Windows could not post the mouse event to its recipient");
            pressedDown?.Invoke();
            var settle = attachedThread != 0 ? Math.Max(delayMs, WindowMessageHoldMs) : delayMs;

            // Unlike system generated message or SendInput, application posted message doesn't carry a snapshot of keyboard state.
            // SendMessage invokes target WndProc directly and behaves differently. The best thing we can do is to wait for some time for target window to process the message.

            // TODO: refactor
            // If we use a persistant thread attached to the input queue, we can return immediately because the keyboard state is held.
            if (settle > 0) Thread.Sleep(settle);
        }
        finally
        {
            if (attachedThread != 0) Win32.AttachThreadInput(thread, attachedThread, false);
        }
    }

    internal static Func<bool> ResolveWindowButtonDown(Guid connection, AppState app, WindowState window,
        string button, RequestContext context)
    {
        var messages = WindowMouseButton(button);
        var target = new HeldInputs.Target(app.Handle, window.Id, window.ProcessId);
        var control = Button(button).Control;
        context.HeldInputs.RequirePointerAvailable(target, button, system: false, connection);
        var geometry = window.Geometry(app, context);
        if (window.MousePosition is not { } position)
        {
            if (!Win32.GetCursorPos(out var cursor))
                throw new NativeFailure("INPUT_UNAVAILABLE", "The current pointer position is unavailable");
            position = new Win32.Point { X = cursor.X - geometry.Pixels.Left, Y = cursor.Y - geometry.Pixels.Top };
        }
        var screen = WindowState.Point(geometry, position.X, position.Y);
        var capture = window.MouseCapture;
        var recipient = capture?.Recipient ?? MouseRecipient(window, screen, context);
        var buttons = (capture?.Buttons ?? 0) | messages.Mask;
        var time = Environment.TickCount64;
        var doubleClick = window.LastMouseDown is { } previous && previous.Recipient == recipient && previous.Button == button
            && time - previous.Time <= Win32.GetDoubleClickTime()
            && Math.Abs((long)screen.X - previous.Position.X) * 2 <= Win32.GetSystemMetrics(Win32.SM_CXDOUBLECLK)
            && Math.Abs((long)screen.Y - previous.Position.Y) * 2 <= Win32.GetSystemMetrics(Win32.SM_CYDOUBLECLK)
            && (Win32.GetClassLongPtr(recipient, Win32.GCL_STYLE) & Win32.CS_DBLCLKS) != 0;
        return () => context.HeldInputs.WindowDown(connection, target, control, button, false, () =>
        {
            PostWindowMouse(window, recipient, doubleClick ? messages.DoubleClick : messages.Down,
                buttons, screen, 0, context.Cancellation);
            window.MousePosition = position;
            window.MouseCapture = new WindowMouseCapture(recipient, buttons);
            window.LastMouseDown = doubleClick ? null : new WindowMouseDown(recipient, button, screen, time);
        }, WindowButtonUp(window, recipient, messages.Mask, messages.Up), null,
            () => DiscardWindowButton(window, recipient, messages.Mask), context.Cancellation);
    }

    private static bool DiscardWindowButton(WindowState window, nint recipient, uint mask)
    {
        if (!RecipientGone(window, recipient)) return false;
        if (window.MouseCapture is { } capture && capture.Recipient == recipient)
        {
            var remaining = capture.Buttons & ~mask;
            window.MouseCapture = remaining == 0 ? null : new WindowMouseCapture(recipient, remaining);
        }
        return true;
    }

    private static Action WindowButtonUp(WindowState window, nint recipient, uint mask, uint message) => () =>
    {
        if (!window.IsCurrent || !window.TryGeometry(out var geometry) || window.MousePosition is not { } position
            || window.MouseCapture is not { } capture || capture.Recipient != recipient)
            throw new NativeFailure("WINDOW_CHANGED", "Cannot locate the original mouse recipient for release");
        // The stored position is relative to the outer window. PostWindowMouse converts screen to child client coordinates.
        var screen = new Win32.Point { X = position.X + geometry.Pixels.Left, Y = position.Y + geometry.Pixels.Top };
        var remaining = capture.Buttons & ~mask;
        PostWindowMouse(window, recipient, message, remaining, screen, 0, CancellationToken.None);
        window.MouseCapture = remaining == 0 ? null : new WindowMouseCapture(recipient, remaining);
    };

    // Each Resolve method below validates one gesture against the window geometry that the caller read, and posts
    // nothing. It returns the step that posts the gesture, which the caller runs on the same dispatcher.

    internal static Func<HoverResult> ResolveMoveWindowMouse(WindowState window, WindowGeometry geometry, double x, double y,
        RequestContext context)
    {
        var screen = WindowState.Point(geometry, x, y);
        var capture = window.MouseCapture;
        var recipient = capture?.Recipient ?? MouseRecipient(window, screen, context);
        WindowMousePoint(window, recipient, screen);
        return () =>
        {
            PostWindowMouse(window, recipient, Win32.WM_MOUSEMOVE, capture?.Buttons ?? 0, screen, 0, context.Cancellation);
            window.MousePosition = new Win32.Point { X = screen.X - geometry.Pixels.Left, Y = screen.Y - geometry.Pixels.Top };
            return new HoverResult(true, HoverRoute.WindowMessage, false);
        };
    }

    // Posted mouse messages take modifiers from PressedKeys, which also drives the attached keyboard state.
    // Every name resolves before the first key is recorded, so an unknown modifier leaves PressedKeys untouched.
    private static Forms.Keys[] WindowModifiers(WindowState window, string[] modifiers)
    {
        var keys = ModifierKeys(modifiers);
        foreach (var key in keys)
            if (window.PressedKeys.Contains(key))
                throw new NativeFailure("INPUT_BUSY", "This key or button is already held; release it before a complete action uses it");
        return keys;
    }

    private static void HoldWindowModifiers(WindowState window, Forms.Keys[] keys)
    {
        foreach (var key in keys) window.PressedKeys.Add(key);
    }

    private static void ReleaseWindowModifiers(WindowState window, Forms.Keys[] keys)
    {
        foreach (var key in keys) window.PressedKeys.Remove(key);
    }

    internal static Action ResolveClickWindowMouse(WindowState window, WindowGeometry geometry, double x, double y, string button,
        int count, string[] modifiers, int? holdMs, RequestContext context, Action pressedDown)
    {
        var hold = holdMs ?? 0;
        if (hold < 0 || hold > context.Config.MaxClickHoldMs)
            throw new NativeFailure("INVALID_ARGUMENT", "The requested click exceeds maxClickHoldMs");
        var messages = WindowMouseButton(button);
        var screen = WindowState.Point(geometry, x, y);
        var recipient = MouseRecipient(window, screen, context);
        WindowMousePoint(window, recipient, screen);
        var pressed = WindowModifiers(window, modifiers);
        var supportDoubleClick = (Win32.GetClassLongPtr(recipient, Win32.GCL_STYLE) & Win32.CS_DBLCLKS) != 0;
        return () =>
        {
            HoldWindowModifiers(window, pressed);
            try
            {
                PostWindowMouse(window, recipient, Win32.WM_MOUSEMOVE, 0, screen, 0, context.Cancellation);
                window.MousePosition = new Win32.Point { X = screen.X - geometry.Pixels.Left, Y = screen.Y - geometry.Pixels.Top };
                for (var click = 0; click < count; click++)
                {
                    context.Check();
                    PostWindowMouse(window, recipient, supportDoubleClick && click % 2 == 1 ? messages.DoubleClick : messages.Down,
                        messages.Mask, screen, hold, context.Cancellation, pressedDown);
                    PostWindowMouse(window, recipient, messages.Up, 0, screen, click + 1 < count ? WindowMessageHoldMs : 0, CancellationToken.None);
                }
            }
            finally { ReleaseWindowModifiers(window, pressed); }
        };
    }

    internal static Action ResolveDragWindowMouse(WindowState window, WindowGeometry geometry, double fromX, double fromY,
        double toX, double toY, string button, string[] modifiers, int durationMs, int steps, RequestContext context, Action pressedDown)
    {
        var messages = WindowMouseButton(button);
        var from = WindowState.Point(geometry, fromX, fromY);
        var to = WindowState.Point(geometry, toX, toY);
        var recipient = MouseRecipient(window, from, context);
        WindowMousePoint(window, recipient, from);
        WindowMousePoint(window, recipient, to);
        var pressed = WindowModifiers(window, modifiers);
        var delay = durationMs / steps;
        return () =>
        {
            HoldWindowModifiers(window, pressed);
            try
            {
                PostWindowMouse(window, recipient, Win32.WM_MOUSEMOVE, 0, from, 0, context.Cancellation);
                window.MousePosition = new Win32.Point { X = from.X - geometry.Pixels.Left, Y = from.Y - geometry.Pixels.Top };
                PostWindowMouse(window, recipient, messages.Down, messages.Mask, from, 0, context.Cancellation, pressedDown);
                var last = from;
                try
                {
                    for (var step = 1; step <= steps; step++)
                    {
                        context.Check();
                        var screen = WindowState.Point(geometry, fromX + (toX - fromX) * step / steps, fromY + (toY - fromY) * step / steps);
                        PostWindowMouse(window, recipient, Win32.WM_MOUSEMOVE, messages.Mask, screen, delay, context.Cancellation);
                        last = screen;
                        window.MousePosition = new Win32.Point { X = screen.X - geometry.Pixels.Left, Y = screen.Y - geometry.Pixels.Top };
                    }
                }
                finally { PostWindowMouse(window, recipient, messages.Up, 0, last, 0, CancellationToken.None); }
            }
            finally { ReleaseWindowModifiers(window, pressed); }
        };
    }

    // System input reaches whichever window is in front, so each posting step checks the foreground and the window
    // under the point again when it runs.
    internal static Func<HoverResult> ResolveMouseMove(AppState app, WindowState window, WindowGeometry geometry, double x, double y,
        RequestContext context)
    {
        var point = WindowState.Point(geometry, x, y);
        Hit(app, window, point, context);
        var move = Move(point);
        return () =>
        {
            Hit(app, window, point, context);
            if (!Win32.GetCursorPos(out var before)) throw new NativeFailure("INPUT_UNAVAILABLE", "The current pointer position is unavailable");
            context.Check();
            Send(move);
            return new HoverResult(true, HoverRoute.SystemPointer, before.X != point.X || before.Y != point.Y);
        };
    }

    internal static Func<bool> ResolveButtonDown(Guid connection, AppState app, WindowState window, string button, RequestContext context)
    {
        var flags = Button(button);
        var target = new HeldInputs.Target(app.Handle, window.Id, window.ProcessId);
        context.HeldInputs.RequirePointerAvailable(target, button, system: true, connection);
        if (!Win32.GetCursorPos(out var point)) throw new NativeFailure("INPUT_UNAVAILABLE", "The current pointer position is unavailable");
        Hit(app, window, point, context);
        return () =>
        {
            if (!Win32.GetCursorPos(out var current)) throw new NativeFailure("INPUT_UNAVAILABLE", "The current pointer position is unavailable");
            Hit(app, window, current, context);
            context.Check();
            return context.HeldInputs.Down(connection, target,
                flags.Control, button, Mouse(flags.Down), Mouse(flags.Up), context.Cancellation);
        };
    }

    private static (ushort Control, uint Down, uint Up) AvailableButton(string button, int count, Forms.Keys[] keys, RequestContext context)
    {
        if (button != "left" && count != 1) throw new NativeFailure("UNSUPPORTED", "Only left clicks support double-click");
        var flags = Button(button);
        context.HeldInputs.RequireAvailable(flags.Control);
        foreach (var key in keys) context.HeldInputs.RequireAvailable((ushort)key);
        return flags;
    }

    internal static Action ResolveClick(AppState app, WindowState window, WindowGeometry geometry, double x, double y, string button,
        int count, string[] modifiers, RequestContext context)
    {
        var keys = ModifierKeys(modifiers);
        var flags = AvailableButton(button, count, keys, context);
        Hit(app, window, WindowState.Point(geometry, x, y), context);
        return () =>
        {
            context.Check();
            WithModifiers(keys, context, () =>
            {
                var point = WindowState.Point(window.RequireObservation(app, context), x, y);
                Hit(app, window, point, context);
                var events = new List<Win32.Input> { Move(point) };
                for (var click = 0; click < count; click++) { events.Add(Mouse(flags.Down)); events.Add(Mouse(flags.Up)); }
                SendSequence(events.ToArray(), accepted => { if (accepted >= 2 && accepted % 2 == 0) Release(Mouse(flags.Up)); });
            });
        };
    }

    internal static Func<Task> ResolveHoldClick(AppState app, WindowState window, WindowGeometry geometry, double x, double y,
        string button, int count, string[] modifiers, int holdMs, RequestContext context, Action pressedDown)
    {
        var keys = ModifierKeys(modifiers);
        var flags = AvailableButton(button, count, keys, context);
        Hit(app, window, WindowState.Point(geometry, x, y), context);
        return async () =>
        {
            var attempted = new List<Forms.Keys>();
            var buttonAttempted = false;
            context.Check();
            try
            {
                foreach (var key in keys)
                {
                    context.Check();
                    context.HeldInputs.RequireAvailable((ushort)key);
                    Send(Keyboard(key, flags: key == Forms.Keys.LWin ? 1u : 0));
                    attempted.Add(key);
                }
                var point = WindowState.Point(window.RequireObservation(app, context), x, y);
                Hit(app, window, point, context);
                Send(Move(point));
                for (var click = 0; click < count; click++)
                {
                    Hit(app, window, point, context);
                    Send(Mouse(flags.Down));
                    buttonAttempted = true;
                    pressedDown();
                    await Task.Delay(holdMs, context.Cancellation);
                    Windows.RequireForeground(app, window, context);
                    Send(Mouse(flags.Up));
                    buttonAttempted = false;
                }
            }
            finally
            {
                if (buttonAttempted) Release(Mouse(flags.Up));
                foreach (var key in attempted.AsEnumerable().Reverse()) Release(Keyboard(key, flags: 2u | (key == Forms.Keys.LWin ? 1u : 0)));
            }
        };
    }

    internal static Action ResolveScroll(AppState app, WindowState window, WindowGeometry geometry, double x, double y, int deltaX,
        int deltaY, RequestContext context)
    {
        var point = WindowState.Point(geometry, x, y);
        Hit(app, window, point, context);
        uint lines = 1, columns = 1;
        if (deltaY != 0 && (!Win32.SystemParametersInfo(0x0068, 0, out lines, 0) || lines == uint.MaxValue || lines == 0)
            || deltaX != 0 && (!Win32.SystemParametersInfo(0x006C, 0, out columns, 0) || columns == 0))
            throw new NativeFailure("UNSUPPORTED", "Windows wheel scrolling does not currently use line/character units");
        var events = new List<Win32.Input> { Move(point) };
        if (deltaY != 0) events.Add(Mouse(0x0800, data: unchecked((uint)(int)Math.Round(deltaY * 120d / lines))));
        if (deltaX != 0) events.Add(Mouse(0x1000, data: unchecked((uint)(int)Math.Round(-deltaX * 120d / columns))));
        return () =>
        {
            Hit(app, window, point, context);
            context.Check();
            Send(events.ToArray());
        };
    }

    // A held button refuses the drag before the window's observation is read, so a busy button is reported as such.
    internal static (WindowGeometry Geometry, Func<Task> Drag) ResolveDrag(AppState app, WindowState window, double fromX, double fromY,
        double toX, double toY, string button, string[] modifiers, int durationMs, int steps, RequestContext context, Action pressedDown)
    {
        var flags = Button(button);
        context.HeldInputs.RequireAvailable(flags.Control);
        var geometry = window.RequireObservation(app, context);
        var keys = ModifierKeys(modifiers);
        foreach (var key in keys) context.HeldInputs.RequireAvailable((ushort)key);
        _ = WindowState.Point(geometry, toX, toY);
        Hit(app, window, WindowState.Point(geometry, fromX, fromY), context);
        return (geometry, async () =>
        {
            var attempted = new List<Forms.Keys>();
            var buttonAttempted = false;
            context.Check();
            try
            {
                foreach (var key in keys)
                {
                    context.Check();
                    context.HeldInputs.RequireAvailable((ushort)key);
                    Send(Keyboard(key, flags: key == Forms.Keys.LWin ? 1u : 0));
                    attempted.Add(key);
                }
                var current = window.RequireObservation(app, context);
                var from = WindowState.Point(current, fromX, fromY);
                Hit(app, window, from, context);
                Send(Move(from), Mouse(flags.Down));
                buttonAttempted = true;
                pressedDown();
                for (var step = 1; step <= steps; step++)
                {
                    await Task.Delay(TimeSpan.FromMilliseconds(durationMs / (double)steps), context.Cancellation);
                    current = window.RequireObservation(app, context);
                    Windows.RequireForeground(app, window, context);
                    Send(Move(WindowState.Point(current, fromX + (toX - fromX) * step / steps, fromY + (toY - fromY) * step / steps)));
                }
            }
            finally
            {
                if (buttonAttempted) Release(Mouse(flags.Up));
                foreach (var key in attempted.AsEnumerable().Reverse()) Release(Keyboard(key, flags: 2u | (key == Forms.Keys.LWin ? 1u : 0)));
            }
        });
    }
}
