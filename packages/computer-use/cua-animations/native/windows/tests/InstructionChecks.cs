// The animator's JSON lines: each instruction it accepts, each line it refuses, and its answers.
using DeepSeek.Cua.Animations;
using Point = System.Windows.Point;

internal static class InstructionChecks
{
    internal static void Run(Action<bool, string> check)
    {
        const string point = """{"id":7,"method":"point","owner":"session-1","window":"66052","timeoutMs":4000,"pointer":{"x":12.5,"y":30,"gesture":""";
        foreach (var (gesture, cue) in new (string, Cue)[]
        {
            ("""{"kind":"move"}""", new(12.5, 30)),
            ("""{"kind":"click","count":2,"holdMs":150}""", new(12.5, 30, 2, 150)),
            ("""{"kind":"drag","toX":40.5,"toY":30,"durationMs":200}""", new(12.5, 30, 1, 0, new Point(40.5, 30), 200)),
        })
            check(Instruction.Parse(point + gesture + "}}", out var id) == new Instruction(7, "point", "session-1", 66052, cue, 4000) && id == 7,
                "A point instruction carries the gesture fields of the helper's prepare frame");
        check(Instruction.Parse("""{"id":8,"method":"settle","owner":"session-1","window":"66052"}""", out _)
            == new Instruction(8, "settle", "session-1", 66052), "A settle instruction names its owner and window");
        check(Instruction.Parse("""{"id":9,"method":"clear","owner":"session-1"}""", out _) == new Instruction(9, "clear", "session-1"),
            "A clear instruction names its owner");
        check(Instruction.Parse("""{"id":15,"method":"hint","owner":"session-1","text":"DeepSeek Harness is paused","shortText":"DSH paused","paused":true}""", out _)
            == new Instruction(15, "hint", "session-1", HintText: "DeepSeek Harness is paused", HintShortText: "DSH paused", Paused: true),
            "A hint instruction sets the owner's temporary status text and paused styling");
        check(Instruction.Parse("""{"id":16,"method":"hint","owner":"session-1","text":null,"shortText":null,"paused":false}""", out _)
            == new Instruction(16, "hint", "session-1", HintText: null, HintShortText: null, Paused: false),
            "A null hint text clears the owner's temporary status text");
        check(Instruction.Parse("""{"id":17,"method":"configure","reducedMotion":false,"defaultHint":"DeepSeek Harness 正在操作","defaultShortHint":"DSH 操作中"}""", out _)
            == new Instruction(17, "configure", ReducedMotion: false, DefaultHint: "DeepSeek Harness 正在操作", DefaultShortHint: "DSH 操作中"),
            "A configure instruction can update the localized default hint text");
        check(Instruction.Parse("""{"id":10,"method":"configure","reducedMotion":true}""", out _)
            == new Instruction(10, "configure", ReducedMotion: true), "A configure instruction sets reducedMotion");
        check(Instruction.Parse("""{"id":11,"method":"configure","reducedMotion":false}""", out _)
            == new Instruction(11, "configure", ReducedMotion: false), "A configure instruction clears reducedMotion");

        check(Instruction.Parse("""{"id":12,"method":"watch","watch":7,"owner":"a","window":"44"}""", out _)
            == new Instruction(12, "watch", "a", 44, Watch: 7), "A watch follows its Session and target window");
        check(Instruction.Parse("""{"id":14,"method":"watch","watch":7,"owner":"a","window":"44","document":"21"}""", out _)
            == new Instruction(14, "watch", "a", 44, Watch: 7, Document: 21), "A transient names its document");
        check(Instruction.Parse("""{"id":13,"method":"unwatch","watch":7}""", out _)
            == new Instruction(13, "unwatch", Watch: 7), "An unwatch removes only the specified subscription");

        const string reordered = """{"pointer":{"gesture":{"count":"unused","kind":"move"},"y":0,"x":0},"window":"1","timeoutMs":1,"owner":"a","id":0,"method":"point"}""";
        check(Instruction.Parse(reordered, out _) == new Instruction(0, "point", "a", 1, new Cue(0, 0), 1),
            "Methods and gesture kinds can follow their fields; a move ignores click-only fields");

        foreach (var refused in new[]
        {
            """{"id":3,"method":"watch","watch":1,"owner":"a","window":"44","document":"invalid"}""",
            """{"id":3,"method":"watch","watch":0,"owner":"a","window":"44"}""", """{"id":3,"method":"unwatch"}""",
            """{"id":3,"method":"blink","owner":"a"}""", """{"id":3,"method":"clear"}""", """{"id":3,"method":"clear","owner":1}""",
            """{"id":3,"method":"hint"}""", """{"id":3,"method":"hint","owner":"a","text":123}""",
            """{"id":3,"method":"hint","owner":"a","text":"Paused","paused":"yes"}""",
            """{"id":3,"method":"configure"}""", """{"id":3,"method":"configure","reducedMotion":"true"}""",
            """{"id":3,"method":"settle","owner":"a"}""", """{"id":3,"method":"settle","owner":"a","window":66052}""",
            """{"id":3,"method":"settle","owner":"a","window":"0x10204"}""",
            """{"id":3,"method":"point","owner":"a","window":"1","pointer":{"x":1,"y":2,"gesture":{"kind":"move"}}}""",
            """{"id":3,"method":"point","owner":"a","window":"1","timeoutMs":0,"pointer":{"x":1,"y":2,"gesture":{"kind":"move"}}}""",
            """{"id":3,"method":"point","owner":"a","window":"1","timeoutMs":9,"pointer":{"x":"1","y":2,"gesture":{"kind":"move"}}}""",
            """{"id":3,"method":"point","owner":"a","window":"1","timeoutMs":9,"pointer":{"x":1,"y":2,"gesture":{"kind":"hover"}}}""",
            """{"id":3,"method":"point","owner":"a","window":"1","timeoutMs":9,"pointer":{"x":1,"y":2,"gesture":{"kind":"click","count":0,"holdMs":0}}}""",
            """{"id":3,"method":"point","owner":"a","window":"1","timeoutMs":9,"pointer":{"x":1,"y":2,"gesture":{"kind":"drag","toX":3,"durationMs":9}}}""",
        })
            check(Instruction.Parse(refused, out var id) == null && id == 3, "A refused line with an integer id can be answered");
        foreach (var unanswerable in new[] { "", "point", "[]", "{}", """{"id":"3","method":"clear","owner":"a"}""", """{"id":1.5,"method":"clear","owner":"a"}""" })
            check(Instruction.Parse(unanswerable, out var id) == null && id == null, "A line without an integer id has no answer");

        check(Instruction.Answer(7) == """{"id":7}""", "An answer names its instruction");
        check(Instruction.Answer(7, "Unknown method, or a missing or invalid field.") == """{"id":7,"error":"Unknown method, or a missing or invalid field."}""",
            "The answer to a refused instruction says why");
    }
}
