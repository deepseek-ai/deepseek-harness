// With --overlays: how long a built animator keeps its border and pointer windows over a window of this process,
// and the opacity of the border window while it fades. Needs a hardware GPU, a desktop session and client-area
// animations.
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows;
using DeepSeek.Cua.Animations;
using Forms = System.Windows.Forms;

internal static class OverlayChecks
{
    private delegate bool WindowCallback(nint window, nint parameter);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, nint parameter);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowTextW(nint window, StringBuilder text, int count);
    [DllImport("user32.dll")] private static extern bool GetLayeredWindowAttributes(nint window, out uint key, out byte alpha, out uint flags);
    [DllImport("user32.dll")] private static extern bool ShowWindow(nint window, int command);

    /// The window opacity of the animator's visible overlay named `caption`, or null when none is visible. A window
    /// that sets no window opacity, as the pointer's does, reports 255.
    private static byte? Overlay(int process, string caption)
    {
        byte? found = null;
        EnumWindows((window, parameter) =>
        {
            var text = new StringBuilder(64);
            if (Win32.GetWindowThreadProcessId(window, out var owner) == 0 || owner != process || !Win32.IsWindowVisible(window)
                || GetWindowTextW(window, text, text.Capacity) == 0 || text.ToString() != caption) return true;
            found = GetLayeredWindowAttributes(window, out _, out var alpha, out _) ? alpha : (byte)255;
            return false;
        }, 0);
        return found;
    }

    private readonly record struct Sample(double At, byte? Border, bool Pointer);

    internal static void Run(string animator)
    {
        ExceptionDispatchInfo? failure = null;
        // The target window needs a thread that dispatches its messages.
        var thread = new Thread(() =>
        {
            try { Check(animator); }
            catch (Exception error) { failure = ExceptionDispatchInfo.Capture(error); }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        failure?.Throw();
    }

    private static void Check(string animator)
    {
        if (!SystemParameters.ClientAreaAnimation)
            throw new Exception("The overlay checks need client-area animations, which this session has switched off");
        Win32.SetThreadDpiAwarenessContext(-4);
        using var target = new Forms.Form
        {
            Text = "DSH overlay check target",
            FormBorderStyle = Forms.FormBorderStyle.None,
            StartPosition = Forms.FormStartPosition.Manual,
            Location = new System.Drawing.Point(200, 200),
            Size = new System.Drawing.Size(640, 400),
            ShowInTaskbar = false,
        };
        using var document = new Forms.Form
        {
            FormBorderStyle = Forms.FormBorderStyle.None, StartPosition = Forms.FormStartPosition.Manual,
            Location = new System.Drawing.Point(160, 140), Size = new System.Drawing.Size(720, 560), ShowInTaskbar = false,
        };
        document.Show();
        target.Show();
        using var process = Process.Start(new ProcessStartInfo(animator)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            StandardInputEncoding = new UTF8Encoding(false),
            UseShellExecute = false,
        })!;
        var answers = new ConcurrentQueue<string>();
        process.OutputDataReceived += (_, line) => { if (line.Data != null) answers.Enqueue(line.Data); };
        process.BeginOutputReadLine();
        var clock = Stopwatch.StartNew();
        var checks = 0;
        void Expect(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
            checks++;
        }

        // Samples the overlays every display frame for `seconds` while the target window dispatches its messages.
        List<Sample> Record(double seconds)
        {
            var samples = new List<Sample>();
            for (var end = clock.Elapsed.TotalSeconds + seconds; clock.Elapsed.TotalSeconds < end; Thread.Sleep(15))
            {
                Forms.Application.DoEvents();
                samples.Add(new(clock.Elapsed.TotalSeconds, Overlay(process.Id, "DSH window border"), Overlay(process.Id, "DSH window pointer") != null));
            }
            return samples;
        }

        var id = 0;
        void Send(string fields)
        {
            id++;
            process.StandardInput.Write($"{{\"id\":{id},{fields}}}\n");
            process.StandardInput.Flush();
            var sentPlan = false;
            var answer = $"{{\"id\":{id}}}";
            for (var end = clock.Elapsed.TotalSeconds + 5; !answers.Contains(answer); Thread.Sleep(15))
            {
                Forms.Application.DoEvents();
                if (!sentPlan && answers.Any(line => line.Contains($"\"event\":\"sample\",\"id\":{id},")))
                {
                    process.StandardInput.WriteLine($$$"""{"id":{{{id}}},"method":"play","plan":{"travelMs":0,"contactMs":0,"dispatchMs":0,"releaseMs":0,"restMs":0,"approach":[],"slide":[],"press":null}}""");
                    process.StandardInput.Flush();
                    sentPlan = true;
                }
                if (clock.Elapsed.TotalSeconds > end) throw new Exception($"The animator did not answer instruction {id}");
            }
            checks++;
        }
        var window = $"\"owner\":\"session\",\"window\":\"{target.Handle.ToInt64()}\"";
        var settle = $"\"method\":\"settle\",{window}";
        const string clear = "\"method\":\"clear\",\"owner\":\"session\"";

        var point = $"\"method\":\"point\",{window},\"timeoutMs\":1000,\"pointer\":{{\"x\":20,\"y\":20,\"gesture\":{{\"kind\":\"move\"}}}}";
        Send($"\"method\":\"watch\",\"watch\":1,{window}");
        Send(point);
        Send($"\"method\":\"watch\",\"watch\":2,{window},\"document\":\"{document.Handle.ToInt64()}\"");
        void ExpectOffset(int x)
        {
            var expected = $"\"rect\":{{\"x\":{x},\"y\":60,";
            var deadline = clock.Elapsed.TotalSeconds + 5;
            while (!answers.Any(line => line.Contains(expected)))
            {
                Forms.Application.DoEvents();
                if (clock.Elapsed.TotalSeconds > deadline) throw new Exception($"Missing pointer offset {x}");
                Thread.Sleep(15);
            }
        }
        ExpectOffset(40);
        target.Left += 100;
        ExpectOffset(140);
        document.Left += 30;
        ExpectOffset(110);
        Send("\"method\":\"unwatch\",\"watch\":2");
        Send(settle);
        var settled = clock.Elapsed.TotalSeconds;
        var stay = Record(29.5);
        Expect(answers.Any(line => line.Contains("\"event\":\"cursor\"") && line.Contains("\"cursor\":{") && line.Contains("\"x\":20,")),
            "The active Session receives the pointer position");
        Expect(stay.Skip(20).All(sample => sample.Pointer), "The pointer stays for 30 seconds after its operation");
        Expect(stay.Skip(20).All(sample => sample.Border == 255), "A lit border is opaque");
        var leave = Record(3);
        var left = leave.FirstOrDefault(sample => !sample.Pointer).At - settled;
        // 30 seconds of stay and a one-second fade, with scheduling tolerance.
        Expect(left is >= 30.9 and <= 31.6 && !leave[^1].Pointer, $"The pointer leaves after its stay and its fade, not after {left:0.00} s");
        Expect(answers.Any(line => line.Contains("\"cursor\":null")), "The subscription observes the pointer leaving");
        Send("\"method\":\"unwatch\",\"watch\":1");
        Expect(leave.All(sample => sample.Border == 255), "A pointer that leaves keeps the border");

        Send(clear);
        var cleared = clock.Elapsed.TotalSeconds;
        var fade = Record(2).Where(sample => sample.At >= cleared).ToList();
        var steps = fade.TakeWhile(sample => sample.Border != null).Select(sample => (int)sample.Border!.Value).ToList();
        Expect(steps.Distinct().Count() >= 10 && steps.Zip(steps.Skip(1), (earlier, later) => later <= earlier).All(falls => falls),
            $"A cleared border fades step by step, not in {steps.Distinct().Count()} steps");
        var faded = fade.FirstOrDefault(sample => sample.Border == null).At - cleared;
        Expect(faded is >= 0.9 and <= 1.3 && fade[^1].Border == null, $"A cleared border is gone after its one-second fade, not after {faded:0.00} s");

        Send(settle);
        Expect(Record(2.5)[^1].Border == 255, "A border lit again after its fade is opaque");
        Send(clear);
        var partial = Record(0.4)[^1].Border;
        Expect(partial is > 0 and < 255, $"A border fades after a clear, at opacity {partial}");
        Send(settle);
        var relit = Record(1.5);
        Expect(relit.Skip(5).All(sample => sample.Border == 255), "A border lit again during its fade returns to opaque and stays");

        ShowWindow(target.Handle, 6);
        var minimized = Record(1);
        Expect(minimized[^1].Border == null && minimized.All(sample => sample.Border is null or 255), "The border of a minimized window leaves without a fade");
        ShowWindow(target.Handle, 9);
        Expect(Record(1.5)[^1].Border == 255, "The border returns with its window");

        Send(point);
        Send(settle);
        var originalSize = target.Size;
        target.Size = new System.Drawing.Size(originalSize.Width, 40);
        var small = Record(1)[^1];
        Expect(small.Border == null && !small.Pointer, "Shrinking a window below the minimum hides both overlays");
        Send(point);
        Send(settle);
        Expect(Record(0.5).All(sample => sample.Border == null && !sample.Pointer), "A small window stays free of overlays during operations");
        target.Size = originalSize;
        var restored = Record(1.5)[^1];
        Expect(restored.Border == 255 && restored.Pointer, "Both overlays return while their owners still hold them");

        Send("\"method\":\"configure\",\"reducedMotion\":true");
        Send(clear);
        var gone = Record(0.3)[^1];
        Expect(gone.Border == null && !gone.Pointer, "Reduced motion clears both drawings without a fade");
        Send(settle);
        Expect(Record(1)[^1].Border == 255, "A new operation resumes tracking after the last surface is gone");
        target.Hide();
        Expect(Record(0.5)[^1].Border == null, "A hidden target loses its border without another operation");
        target.Show();
        Expect(Record(1)[^1].Border == 255, "Showing the target restores its static border");
        target.Close();
        Expect(Record(0.5)[^1].Border == null, "Destroying the target removes the static border");

        process.StandardInput.Close();
        Expect(process.WaitForExit(5000) && process.ExitCode == 0, "The animator exits when its input closes");
        Console.WriteLine($"PASS overlay lifetime ({checks} checks)");
    }
}
