// Draws the operated-window border and the virtual pointer for a Host that writes one JSON instruction per line to
// standard input and reads one answer per line from standard output. Closing standard input ends the process.
using System.Text;
using System.Text.Json;
using System.Windows.Threading;

namespace DeepSeek.Cua.Animations;

internal static class Animator
{
    /// Writes one diagnostic line for an error that the animator survives.
    internal static void Report(string code, Exception error) => Diagnostic($"{code}: {error.GetType().Name}");

    internal static void Diagnostic(string line)
    {
        try { Console.Error.WriteLine(line); }
        catch (Exception closed) when (closed is IOException or ObjectDisposedException)
        {
            _ = closed; // A closed diagnostic stream must not stop the animations.
        }
    }

    [STAThread]
    private static void Main()
    {
        var ui = Dispatcher.CurrentDispatcher;
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { NewLine = "\n" };
        var json = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
        var feedback = new WindowFeedback((watch, panel) => Write(JsonSerializer.Serialize(new
        {
            @event = "cursor", watch,
            cursor = panel?.Cursor,
            rect = panel?.Rect,
        }, json)));

        void Write(string line)
        {
            try
            {
                lock (output)
                {
                    output.WriteLine(line);
                    output.Flush();
                }
            }
            catch (Exception closed) when (closed is IOException or ObjectDisposedException)
            {
                _ = closed; // A Host that has gone closes standard input next, which ends this process.
            }
        }

        void Answer(long id, string? error = null) => Write(Instruction.Answer(id, error));

        // Accessed only on the UI dispatcher. Each plan belongs to one in-flight point.
        var waiting = new Dictionary<long, TaskCompletionSource<PointerMotion.Plan>>();
        async Task<PointerMotion.Plan> Plan(long id, object sample, CancellationToken token)
        {
            var ready = new TaskCompletionSource<PointerMotion.Plan>(TaskCreationOptions.RunContinuationsAsynchronously);
            waiting.Add(id, ready);
            try
            {
                using var cancel = token.Register(() => ready.TrySetCanceled());
                Write(JsonSerializer.Serialize(sample, json));
                return await ready.Task;
            }
            finally { waiting.Remove(id); }
        }

        // Answers when the input that the cue stands for should be posted, at the latest when the instruction's bound passes.
        async Task Point(Instruction instruction)
        {
            using var bound = new CancellationTokenSource(instruction.TimeoutMs);
            try
            {
                if (TargetWindow.Find(instruction.Window) is { } target)
                    await feedback.Present(target, instruction.Owner, instruction.Cue, instruction.Id, sample => Plan(instruction.Id, sample, bound.Token), bound.Token);
            }
            catch (OperationCanceledException) when (bound.IsCancellationRequested)
            {
                // The pointer finishes the motion it has started; the Host posts its input now.
            }
            catch (Exception error) { Report("NATIVE_FEEDBACK_POINTER", error); }
            Answer(instruction.Id);
        }

        // Drawing never fails an instruction: a window that does not exist draws nothing, and a drawing error goes
        // to standard error. `settle` and `clear` are answered before they draw.
        void Accept(string line)
        {
            if (Instruction.Parse(line, out var id) is not { } instruction)
            {
                if (id is { } refused) Answer(refused, "Unknown method, or a missing or invalid field.");
                else Diagnostic("dsh-cua-animator: ignored a line without a numeric id.");
                return;
            }
            if (instruction.Plan is { } plan)
            {
                if (waiting.TryGetValue(instruction.Id, out var ready)) ready.TrySetResult(plan);
                return;
            }
            if (instruction.Method == "point")
            {
                _ = Point(instruction);
                return;
            }
            Answer(instruction.Id);
            try
            {
                if (instruction.Method == "configure") feedback.SetReducedMotion(instruction.ReducedMotion);
                else if (instruction.Method == "watch") feedback.Watch(instruction.Watch, instruction.Owner, instruction.Window, instruction.Document);
                else if (instruction.Method == "unwatch") feedback.Unwatch(instruction.Watch);
                else if (instruction.Method == "clear") feedback.Clear(instruction.Owner);
                else
                {
                    feedback.FinishedInput(instruction.Owner);
                    if (TargetWindow.Find(instruction.Window) is { } target) feedback.Light(target, instruction.Owner);
                }
            }
            catch (Exception error) { Report("NATIVE_FEEDBACK_BORDER", error); }
        }

        var drawing = Thread.CurrentThread;
        new Thread(() =>
        {
            using var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            try
            {
                while (input.ReadLine() is { } line) ui.InvokeAsync(() => Accept(line));
            }
            catch (IOException error) { Report("NATIVE_FEEDBACK_INPUT", error); }
            // The Host closed the connection: every border and pointer leaves with the process.
            ui.BeginInvokeShutdown(DispatcherPriority.Send);
            if (!drawing.Join(TimeSpan.FromSeconds(2))) Environment.Exit(0);
        }) { IsBackground = true, Name = "dsh-cua-animator-input" }.Start();
        Dispatcher.Run();
    }
}
