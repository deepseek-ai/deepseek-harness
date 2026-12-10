// Raw Input for the interactive desktop. Only the latest unmarked input time survives a message.
using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;
using Forms = System.Windows.Forms;

namespace DeepSeek.Cua.Windows;

internal sealed class DesktopActivity : Forms.NativeWindow, IDisposable
{
    // RAWMOUSE and RAWKEYBOARD carry 32-bit extra information on both Windows architectures.
    internal const uint AgentInputTag = 0x44534843;
    private const uint InputSink = 0x100;
    private const uint RemoveDevice = 1;
    private const int WmInput = 0x00FF;
    private const uint RidInput = 0x10000003;
    private readonly uint headerSize = (uint)Marshal.SizeOf<Header>();
    private long lastInput;
    private long lastKeyboardInput;
    private bool unreadable;
    private readonly bool registered;
    private readonly WindowActivity activity;

    [StructLayout(LayoutKind.Sequential)]
    private struct Device { internal ushort Page, Usage; internal uint Flags; internal nint Target; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Header { internal uint Type, Size; internal nint Device, Parameter; }
    // RAWMOUSE and RAWKEYBOARD place their source tags at different offsets.
    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct Payload
    {
        [FieldOffset(4)] internal RawMouseButtons Buttons;
        [FieldOffset(20)] internal uint MouseExtra;
        [FieldOffset(12)] internal uint KeyboardExtra;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Packet { internal Header Header; internal Payload Data; }
    [StructLayout(LayoutKind.Sequential)]
    private struct LastInputInfo { internal uint Size, Tick; }

    [DllImport("user32.dll")] private static extern bool RegisterRawInputDevices(Device[] devices, uint count, uint size);
    [DllImport("user32.dll")] private static extern uint GetRawInputData(nint input, uint command, out Packet packet, ref uint size, uint headerSize);
    [DllImport("user32.dll")] private static extern bool GetLastInputInfo(ref LastInputInfo input);
    [DllImport("user32.dll")] private static extern uint GetMessageTime();
    [DllImport("kernel32.dll")] internal static extern long GetTickCount64();

    internal DesktopActivity(WindowActivity activity)
    {
        this.activity = activity;
        try
        {
            CreateHandle(new Forms.CreateParams { Parent = (nint)(-3) });
            Register(InputSink, Handle);
            registered = true;
            var initial = new LastInputInfo { Size = (uint)Marshal.SizeOf<LastInputInfo>() };
            if (!GetLastInputInfo(ref initial)) throw new NativeFailure("INPUT_UNAVAILABLE", "Windows could not read the last desktop input time");
            lastInput = Expand(initial.Tick);
            lastKeyboardInput = lastInput;
        }
        catch (Exception error) when (error is NativeFailure or System.ComponentModel.Win32Exception)
        {
            // Reads and release operations remain available when monitoring cannot start.
            unreadable = true;
            NativeServer.Report("INPUT_UNAVAILABLE", error);
        }
    }

    private static void Register(uint flags, nint target)
    {
        Device[] devices = [new() { Page = 1, Usage = 2, Flags = flags, Target = target },
            new() { Page = 1, Usage = 6, Flags = flags, Target = target }];
        if (!RegisterRawInputDevices(devices, (uint)devices.Length, (uint)Marshal.SizeOf<Device>()))
            throw new NativeFailure("INPUT_UNAVAILABLE", "Windows could not register or release desktop input observation");
    }

    internal static long Expand(uint tick)
    {
        var now = GetTickCount64();
        return now - unchecked((uint)now - tick);
    }

    protected override void WndProc(ref Forms.Message message)
    {
        if (message.Msg == WmInput)
        {
            var size = (uint)Marshal.SizeOf<Packet>();
            if (GetRawInputData(message.LParam, RidInput, out var packet, ref size, headerSize) == uint.MaxValue)
                Volatile.Write(ref unreadable, true);
            else if (packet.Header.Type switch { 0 => packet.Header.Device != 0 || packet.Data.MouseExtra != AgentInputTag,
                1 => packet.Header.Device != 0 || packet.Data.KeyboardExtra != AgentInputTag, _ => false })
            {
                var time = Expand(GetMessageTime());
                Interlocked.Exchange(ref lastInput, Math.Max(lastInput, time));
                if (packet.Header.Type == 1)
                {
                    Interlocked.Exchange(ref lastKeyboardInput, Math.Max(lastKeyboardInput, time));
                    WindowInputMonitor.Keyboard(activity, time);
                }
                else WindowInputMonitor.Mouse(activity, packet.Data.Buttons, time);
            }
        }
        base.WndProc(ref message);
    }

    internal long? IdleTime(InputEvents events)
    {
        if (Volatile.Read(ref unreadable)) throw new NativeFailure("INPUT_UNAVAILABLE", "Windows could not classify desktop input; restart Computer Use");
        return GetTickCount64() - (events == InputEvents.Keyboard ? Interlocked.Read(ref lastKeyboardInput) : Interlocked.Read(ref lastInput));
    }

    public void Dispose()
    {
        try { if (registered) Register(RemoveDevice, 0); }
        finally { if (Handle != IntPtr.Zero) DestroyHandle(); }
    }
}
