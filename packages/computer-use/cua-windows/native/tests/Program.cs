// Portable checks exercise admission, pattern action schemas, framing, text offsets, and model-visible formatting.
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;
using Json.Schema;
using Keys = System.Windows.Forms.Keys;

if (args.Length == 3 && args[0] == "--shared-job-child")
{
    if (args[1] == "join") SharedJob.JoinCurrentProcess(args[2]);
    Console.Out.WriteLine("ready");
    Console.Out.Flush();
    Thread.Sleep(TimeSpan.FromMinutes(1));
    return;
}

var checks = 0;
void Check(bool condition, string message)
{
    if (!condition) throw new Exception(message);
    checks++;
}
void Refuses(Action action, string code)
{
    try { action(); throw new Exception("Expected refusal: " + code); }
    catch (NativeFailure failure) { Check(failure.Code == code, "Unexpected refusal: " + failure.Code); }
}

var editorId = "Fixture.Editor!App";
var originalPath = Path.GetFullPath("Editor.exe");
var movedPath = Path.GetFullPath(Path.Combine("moved", "Editor.exe"));
var original = ApplicationAuthorization.Create(editorId, "Editor", originalPath);
var updated = ApplicationAuthorization.Create(editorId, "Updated Editor", movedPath);
var authorization = JsonSerializer.SerializeToElement(original, WireJson.Options);
Check(!authorization.TryGetProperty("persistable", out _), "Serialized application authorization omits persistable");
Check(original.Id == updated.Id, "Versions and copies declaring the same AUMID share consent");
Check(original.Id != ApplicationAuthorization.Create("Fixture.Editor!Other", "Other", originalPath).Id,
    "Distinct application identifiers do not share consent even at the same executable path");
Check(original.Id == Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(
    System.Text.Encoding.UTF8.GetBytes("windows-aumid\0" + editorId))), "Existing AUMID authorization keys remain stable");
Check(ApplicationAuthorization.Create(originalPath, "Editor", originalPath).Id
    != ApplicationAuthorization.Create(movedPath, "Editor", movedPath).Id,
    "Unidentified applications use separate canonical paths");
var observed = ApplicationAuthorization.Create(originalPath, "Editor", originalPath,
    [editorId, null, "", editorId, "Shell.Editor"], [originalPath, originalPath.ToUpperInvariant(), movedPath]);
Check(observed.Attributes["windows.aumid"].SequenceEqual(new[] { editorId, "Shell.Editor" }),
    "Window, package and Shell AUMIDs contribute nonempty distinct permission attributes");
Check(observed.Attributes["windows.executablePath"].Length == 2, "Permission paths ignore case and retain distinct locations");
Check(observed.Id == ApplicationAuthorization.Create(originalPath, "Editor", originalPath).Id,
    "Additional permission attributes do not replace the native application identifier");

var handshakeConfig = new JsonObject
{
    ["maxRequestBytes"] = 8192, ["maxResponseBytes"] = 8192, ["axTimeoutMs"] = 10, ["textEventIntervalMs"] = 0,
    ["screenshotTimeoutMs"] = 10, ["timeoutMs"] = 50, ["graceMs"] = 10, ["pollIntervalMs"] = 1,
    ["maxClickHoldMs"] = 25,
    ["inputGap"] = JsonNode.Parse("""{"show":{"quietForMs":500,"maxWaitMs":2000,"events":"keyboard"},"activate":{"quietForMs":1000,"maxWaitMs":4000,"events":"keyboard"},"useSystemInput":{"quietForMs":500,"maxWaitMs":1000,"events":"all"}}"""),
};
NativeConfig ReadConfig() => NativeConfig.Parse(JsonSerializer.SerializeToElement(handshakeConfig));
Check(ReadConfig().MaxDiffNotifications == 50, "An existing handshake defaults to 50 distinct notifications");
handshakeConfig["maxDiffNotifications"] = 2;
Check(ReadConfig().MaxDiffNotifications == 2, "The handshake overrides the diff limit independently of tree traversal");
foreach (var invalid in new[] { "0", "-1", "1.5", "2147483648", "null", "\"2\"" })
{
    handshakeConfig["maxDiffNotifications"] = JsonNode.Parse(invalid);
    Refuses(() => ReadConfig(), "INVALID_CONFIG");
}

handshakeConfig.Remove("maxDiffNotifications");
Check(ReadConfig().RecentActivityWindowMs == 30_000, "Each use starts a thirty-second watch by default");
handshakeConfig["recentActivityWindowMs"] = "off";
Check(ReadConfig().RecentActivityWindowMs == 0, "Off suppresses history for this reader");
handshakeConfig["recentActivityWindowMs"] = 1;
Check(ReadConfig().RecentActivityWindowMs == 1, "Per-connection history reaches native admission");
handshakeConfig["recentActivityWindowMs"] = 0;
Refuses(() => ReadConfig(), "INVALID_CONFIG");
handshakeConfig["recentActivityWindowMs"] = 60_000;
Check(!ReadConfig().SimulateUserInput, "An ordinary connection dispatches as an agent");
handshakeConfig["simulateUserInput"] = true;
Check(ReadConfig().SimulateUserInput, "User simulation belongs to the configured connection");
handshakeConfig["simulateUserInput"] = "true";
Refuses(() => ReadConfig(), "INVALID_CONFIG");
handshakeConfig.Remove("simulateUserInput");
var ownerReadKey = Guid.NewGuid();
handshakeConfig["activityReadKey"] = ownerReadKey.ToString("D");
Check(ReadConfig().ActivityReadKey == ownerReadKey, "The private read key belongs to the connection handshake");
foreach (var invalidKey in new[] { "null", "false", "1", "\"bad-key\"" })
{
    handshakeConfig["activityReadKey"] = JsonNode.Parse(invalidKey);
    Refuses(() => ReadConfig(), "INVALID_CONFIG");
}
handshakeConfig.Remove("activityReadKey");
var validGap = handshakeConfig["inputGap"]!.DeepClone();
handshakeConfig["inputGap"]!["show"] = "off";
Check(ReadConfig().InputGap.Show is null, "Show off disables admission without changing the other policies");
Check(ReadConfig().InputGap.Activate == new InputGapPolicy(1000, 4000, InputEvents.Keyboard)
    && ReadConfig().InputGap.UseSystemInput == new InputGapPolicy(500, 1000, InputEvents.All), "Show off preserves foreground and system-input protection");
foreach (var action in new[] { "show", "activate", "useSystemInput" })
foreach (var invalid in new[] { "null", "false", "0", "\"none\"", "\"off\"" })
{
    if (action == "show" && invalid == "\"off\"") continue;
    handshakeConfig["inputGap"] = validGap.DeepClone();
    handshakeConfig["inputGap"]![action] = JsonNode.Parse(invalid);
    Refuses(() => ReadConfig(), "INVALID_CONFIG");
}
foreach (var invalid in new[] { "null", "[]", "{}", "{\"unknown\":{}}" })
{
    handshakeConfig["inputGap"] = JsonNode.Parse(invalid);
    Refuses(() => ReadConfig(), "INVALID_CONFIG");
}
foreach (var action in new[] { "show", "activate", "useSystemInput" })
foreach (var field in new[] { "quietForMs", "maxWaitMs", "events" })
foreach (var invalid in new[] { "null", "false", "0", "-1", "1.5", "2147483648", "\"other\"" })
{
    handshakeConfig["inputGap"] = validGap.DeepClone();
    handshakeConfig["inputGap"]![action]![field] = JsonNode.Parse(invalid);
    Refuses(() => ReadConfig(), "INVALID_CONFIG");
}
handshakeConfig["inputGap"] = validGap;
await ActivityChecks.Run(Check);
NotificationChecks.Run(Check);
await NotificationCleanupChecks.Run(Check);
AccessibilityTraversalChecks.Run(Check);
ApplicationIconChecks.Run(Check);
SharedJobChecks.Run(Check);

var request = NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"getState","params":{"appHandle":"app","maxElements":20,"maxDepth":5}}"""));
Check(request.Method == "getState" && request.Id == "one", "Valid requests retain correlation and method");
Check(!request.Prepare, "A request that does not ask for it sends no prepare frame");
foreach (var (flag, asked) in new[] { ("true", true), ("false", false) })
    Check(NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"typeText","params":{"appHandle":"app","text":"hello"},"prepare":""" + flag + "}")).Prepare == asked,
        "A request asks for its own prepare frame");
foreach (var field in new[] { "\"prepare\":1", "\"prepare\":\"true\"", "\"prepare\":null", "\"extra\":true" })
    Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"typeText","params":{"appHandle":"app","text":"hello"},""" + field + "}")),
        "INVALID_ARGUMENT");
var fullTreeRequest = NativeRequest.Parse(WireJson.Parse("""{"id":"full","method":"getState","params":{"appHandle":"app","maxElements":20,"maxDepth":5,"showDiff":false}}"""));
Check(!fullTreeRequest.Params.GetProperty("showDiff").GetBoolean(), "Explicit full-tree reads remain supported");
var diffRequest = NativeRequest.Parse(WireJson.Parse("""{"id":"diff","method":"getState","params":{"appHandle":"app","maxElements":20,"maxDepth":5,"showDiff":true}}"""));
Check(diffRequest.Id == "diff" && diffRequest.Params.GetProperty("showDiff").GetBoolean(), "Difference requests reach the executor with their correlation ID");
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"diff","method":"getState","params":{"appHandle":"app","maxElements":20,"maxDepth":5,"showDiff":"true"}}""")), "INVALID_ARGUMENT");
foreach (var (maxElements, maxDepth) in new[] { (1, 1), (7, 3), (10000, 100) })
{
    var observation = NativeRequest.Parse(WireJson.Parse(System.Text.Json.JsonSerializer.Serialize(new
    {
        id = "limits", method = "getState", @params = new { appHandle = "app", windowId = "1", maxElements, maxDepth },
    })));
    Check(observation.Params.GetProperty("maxElements").GetInt32() == maxElements
        && observation.Params.GetProperty("maxDepth").GetInt32() == maxDepth,
        "Native accessibility requests retain per-read traversal limits");
}
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"click","params":{"appHandle":"app","windowId":"1","x":-1,"y":2}}""")), "INVALID_ARGUMENT");
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"getState","params":{"appHandle":"app","maxElements":0,"maxDepth":5}}""")), "INVALID_ARGUMENT");
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"getState","params":{"appHandle":"app","maxElements":10001,"maxDepth":100}}""")), "INVALID_ARGUMENT");
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"getState","params":{"appHandle":"app","maxElements":10000,"maxDepth":101}}""")), "INVALID_ARGUMENT");
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"one","method":"typeText","params":{"appHandle":"app","text":"hello","unowned":1}}""")), "INVALID_ARGUMENT");
foreach (var query in new string?[] { "", null, " \t\n", "Editor" })
{
    var search = NativeRequest.Parse(WireJson.Parse(System.Text.Json.JsonSerializer.Serialize(new
    {
        id = "all-apps", method = "findApps", @params = new { query, maxAppMatches = 1 },
    })));
    Check(search.Params.GetProperty("query").GetString() == query, "Application query admission preserves strings and null");
}
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"search","method":"findApps","params":{"maxAppMatches":1}}""")), "INVALID_ARGUMENT");
Refuses(() => WireJson.Parse("""{"id":"one","id":"two"}"""), "INVALID_REQUEST");
Refuses(() => WireJson.Parse("""{"params":{"x":1,"x":2}}"""), "INVALID_REQUEST");
foreach (var path in new[] { @"C:\Tools\Editor.exe", @"D:\Portable Apps\编辑器.exe", @"\\server\tools\Editor.exe" })
{
    var selection = NativeRequest.Parse(WireJson.Parse(System.Text.Json.JsonSerializer.Serialize(new
    {
        id = "select", method = "getApp", @params = new { selector = path },
    })));
    Check(selection.Params.GetProperty("selector").GetString() == path, "Executable selection preserves the exact path on the wire");
}
foreach (var method in new[] { "listActions", "performAction", "invoke", "mouseMove", "click", "setValue", "selectText" })
{
    var parameters = new Dictionary<string, string>
    {
        ["appHandle"] = "app", ["windowId"] = "1", ["snapshotId"] = "snapshot", ["elementId"] = "42/-7/9",
    };
    if (method == "performAction") parameters["action"] = "Invoke.Invoke";
    if (method == "setValue") parameters["value"] = "text";
    if (method == "selectText") parameters["text"] = "text";
    var operation = NativeRequest.Parse(WireJson.Parse(System.Text.Json.JsonSerializer.Serialize(new
    {
        id = "element", method, @params = parameters,
    })));
    Check(operation.Params.GetProperty("elementId").GetString() == "42/-7/9", "Element operations preserve slash-separated RuntimeIds: " + method);
}
foreach (var mouseButton in new[] { "left", "right", "middle" })
foreach (var direction in new[] { "down", "up" })
{
    var toggle = NativeRequest.Parse(WireJson.Parse(System.Text.Json.JsonSerializer.Serialize(new
    {
        id = "mouse", method = "toggleMouse", @params = new { appHandle = "app", windowId = "1", mouseButton, direction },
    })));
    Check(toggle.Params.GetProperty("mouseButton").GetString() == mouseButton
        && toggle.Params.GetProperty("direction").GetString() == direction,
        "Mouse-button events retain the explicit button and direction");
}
foreach (var invalid in new[]
{
    """{"appHandle":"app","windowId":"1","mouseButton":"left","direction":"down","taskId":"other"}""",
    """{"appHandle":"app","windowId":"1","mouseButton":"left"}""",
    """{"appHandle":"app","windowId":"1","direction":"down"}""",
    """{"appHandle":"app","mouseButton":"left","direction":"down"}""",
    """{"appHandle":"app","windowId":"1","mouseButton":"back","direction":"down"}""",
    """{"appHandle":"app","windowId":"1","mouseButton":"left","direction":"press"}""",
    """{"appHandle":"app","windowId":"1","mouseButton":"left","direction":"down","x":1,"y":2}""",
})
    Refuses(() => NativeRequest.Parse(WireJson.Parse("{\"id\":\"mouse\",\"method\":\"toggleMouse\",\"params\":" + invalid + "}")), "INVALID_ARGUMENT");

foreach (var method in new[] { "getHeldInputs", "releaseHeldInputs" })
{
    var query = $$$"""{"id":"holds","method":"{{{method}}}","params":{}}""";
    Check(NativeRequest.Parse(WireJson.Parse(query)).Method == method, "Held-input operations use the requesting connection");
    Refuses(() => NativeRequest.Parse(WireJson.Parse($$$"""{"id":"holds","method":"{{{method}}}","params":{"taskId":"other"}}""")), "INVALID_ARGUMENT");
}
HeldInputChecks.Run(Check, Refuses);

var clientOffset = new Win32.Point { X = 144, Y = -72 };
Check(clientOffset.AtDpi(144, 144) is { X: 144, Y: -72 }, "Matching DPI leaves the client offset unchanged");
Check(clientOffset.AtDpi(144, 96) is { X: 96, Y: -48 }, "A DPI-unaware recipient receives its client units at 150 percent scaling");
Check(clientOffset.AtDpi(96, 120) is { X: 180, Y: -90 }, "Mouse message coordinates scale both axes for the recipient");

var clientArea = new Win32.Rect { Right = 500, Bottom = 301 };
Check(clientArea.FromCenter(-4, 6) is { X: 246, Y: 156 }, "Window motion starts at the center of the client area");
Check(clientArea.FromCenter(int.MaxValue, int.MinValue) is { X: 499, Y: 0 }, "Extreme motion stops at the top right pixel");
Check(clientArea.FromCenter(int.MinValue, int.MaxValue) is { X: 0, Y: 300 }, "Extreme motion stops at the bottom left pixel");
Check(clientArea.FromCenter(0, 0) is { X: 250, Y: 150 }, "Zero motion returns to the center after reaching an edge");
Check(new Win32.Rect { Right = 1, Bottom = 1 }.FromCenter(-1, 1) is { X: 0, Y: 0 }, "One-pixel client areas have one destination");

var actionSchema = NativeRequest.Parse(WireJson.Parse("""{"id":"schema","method":"getActionSchema","params":{"action":"Invoke.Invoke"}}"""));
Check(actionSchema.Params.EnumerateObject().Select(item => item.Name).SequenceEqual(["action"]),
    "Action schema requests carry only the exact action name");
foreach (var parameters in new[] { """{}""", """{"action":""}""", """{"action":"Invoke.Invoke","appHandle":"app"}""",
    """{"action":"Invoke.Invoke","windowId":"1"}""", """{"action":"Invoke.Invoke","elementId":"1"}""" })
    Refuses(() => NativeRequest.Parse(WireJson.Parse("{\"id\":\"schema\",\"method\":\"getActionSchema\",\"params\":" + parameters + "}")), "INVALID_ARGUMENT");

var newInstance = NativeRequest.Parse(WireJson.Parse("""{"id":"new-instance","method":"launchApp","params":{"appHandle":"selected"}}"""));
Check(newInstance.Method == "launchApp" && newInstance.Params.GetProperty("appHandle").GetString() == "selected",
    "New-instance launch retains the selected application handle");
Refuses(() => NativeRequest.Parse(WireJson.Parse("""{"id":"new-instance","method":"launchApp","params":{"appHandle":"selected","windowId":"1"}}""")), "INVALID_ARGUMENT");
var launch = NativeRequest.Parse(WireJson.Parse("""{"id":"launch","method":"launchApp","params":{"appHandle":"pending"}}"""));
Check(launch.Method == "launchApp" && launch.Params.GetProperty("appHandle").GetString() == "pending",
    "Host launch continuation retains the selected application handle");
foreach (var parameters in new[] { "{}", "{\"appHandle\":\"\"}", "{\"selector\":\"Example.App\"}",
    "{\"appHandle\":\"pending\",\"appId\":\"Other.App\"}", "{\"appHandle\":\"pending\",\"arguments\":\"--other\"}" })
    Refuses(() => NativeRequest.Parse(WireJson.Parse("{\"id\":\"launch\",\"method\":\"launchApp\",\"params\":" + parameters + "}")), "INVALID_ARGUMENT");

Check(NativeControlFrame.Parse(WireJson.Parse("""{"type":"close"}"""), null) == NativeControl.Close, "Connection close needs no active operation");
Check(NativeControlFrame.Parse(WireJson.Parse("""{"type":"cancel","id":"one"}"""), "one") == NativeControl.Cancel, "Cancellation matches the live operation");
Check(NativeControlFrame.Parse(WireJson.Parse("""{"type":"cancel","id":"one"}"""), "one", completed: true) == NativeControl.CompletedCancel,
    "Cancellation can identify a discarded reply after the matching operation completes");
foreach (var completed in new[] { false, true })
    Check(NativeControlFrame.Parse(WireJson.Parse("""{"type":"dispatch","id":"one"}"""), "one", completed) == NativeControl.Dispatch,
        "Dispatch matches the latest operation whether or not it has completed");
foreach (var frame in new[] { "null", "[]", "{}", "{\"type\":1}",
    "{\"type\":\"close\",\"extra\":1}", "{\"type\":\"cancel\"}",
    "{\"type\":\"cancel\",\"id\":null}", "{\"type\":\"cancel\",\"id\":1}",
    "{\"type\":\"cancel\",\"id\":\"other\"}", "{\"type\":\"cancel\",\"id\":\"one\",\"extra\":1}",
    "{\"type\":\"dispatch\"}", "{\"type\":\"dispatch\",\"id\":\"other\"}", "{\"type\":\"dispatch\",\"id\":\"one\",\"extra\":1}" })
    Refuses(() => NativeControlFrame.Parse(WireJson.Parse(frame), "one"), "INVALID_REQUEST");
Refuses(() => NativeControlFrame.Parse(WireJson.Parse("""{"type":"cancel","id":null}"""), null), "INVALID_REQUEST");
Refuses(() => NativeControlFrame.Parse(WireJson.Parse("""{"type":"cancel","id":"one"}"""), null), "INVALID_REQUEST");
Refuses(() => NativeControlFrame.Parse(WireJson.Parse("""{"type":"dispatch","id":"one"}"""), null), "INVALID_REQUEST");

foreach (var (gesture, expected) in new (PointerGesture, string)[]
{
    (new PointerGesture.Move(), """{"kind":"move"}"""),
    (new PointerGesture.Click(2, 150), """{"kind":"click","count":2,"holdMs":150}"""),
    (new PointerGesture.Drag(40.5, 30, 200), """{"kind":"drag","toX":40.5,"toY":30,"durationMs":200}"""),
})
    Check(JsonSerializer.Serialize(OperationPrepare.Frame("call-1", new(7, 12.5, 30, gesture), wait: true), WireJson.Options)
        == """{"type":"prepare","requestId":"call-1","wait":true,"pointer":{"x":12.5,"y":30,"gesture":""" + expected + "}}",
        "A prepare frame names its request, whether it waits, and its pointer input");
Check(JsonSerializer.Serialize(OperationPrepare.Frame("call-1", null, wait: false), WireJson.Options)
    == """{"type":"prepare","requestId":"call-1","wait":false}""", "A prepare frame without pointer input carries none");
Check(JsonSerializer.Serialize(new ActivateResult(new ActionResult(true, null), 42), WireJson.Options)
    == """{"dispatched":true,"foregroundChanged":null,"windowId":"42"}""", "An activation reply names the window it brought to the foreground");
Check(OperationPrepare.WaitLimit(60_000, TimeSpan.FromMilliseconds(250), new PointerGesture.Move()) == TimeSpan.FromSeconds(2)
    && OperationPrepare.WaitLimit(3250, TimeSpan.FromMilliseconds(250), new PointerGesture.Move()) == TimeSpan.FromSeconds(2),
    "The wait lasts at most two seconds");
Check(OperationPrepare.WaitLimit(3000, TimeSpan.FromMilliseconds(250), new PointerGesture.Move()) == TimeSpan.FromMilliseconds(1750),
    "The wait for a move ends one second before the request's deadline");
Check(OperationPrepare.WaitLimit(3000, TimeSpan.FromMilliseconds(250), new PointerGesture.Click(2, 300)) == TimeSpan.FromMilliseconds(1150),
    "The wait for a click also leaves time for every press it holds");
Check(OperationPrepare.WaitLimit(3000, TimeSpan.FromMilliseconds(250), new PointerGesture.Drag(10, 20, 750)) == TimeSpan.FromMilliseconds(1000),
    "The wait for a drag also leaves time for the drag");
foreach (var (x, y, inside) in new[] { (0d, 0d, true), (299.5, 199.5, true), (300, 100, false), (100, 200, false), (-1, 100, false), (100, -1, false) })
    Check(OperationPrepare.InWindow(new(7, x, y, new PointerGesture.Move()), 300, 200) == inside,
        "Only a position inside the window is pointer input of a prepare frame");
{
    var rectangle = new Win32.Rect { Left = 100, Top = 200, Right = 400, Bottom = 400 };
    OperationPrepare.RequireUnchanged(rectangle, 96, rectangle, 96);
    Refuses(() => OperationPrepare.RequireUnchanged(rectangle, 96, rectangle with { Left = 101 }, 96), "WINDOW_CHANGED");
    Refuses(() => OperationPrepare.RequireUnchanged(rectangle, 96, rectangle with { Top = 201 }, 96), "WINDOW_CHANGED");
    Refuses(() => OperationPrepare.RequireUnchanged(rectangle, 96, rectangle with { Right = 401 }, 96), "WINDOW_CHANGED");
    Refuses(() => OperationPrepare.RequireUnchanged(rectangle, 96, rectangle with { Bottom = 401 }, 96), "WINDOW_CHANGED");
    Refuses(() => OperationPrepare.RequireUnchanged(rectangle, 96, rectangle, 144), "WINDOW_CHANGED");
}
{
    var sent = new List<object>();
    OperationPrepare? operationPrepare = null;
    var answered = false;
    operationPrepare = new(frame => { sent.Add(frame); if (answered) operationPrepare!.Dispatch(); return Task.CompletedTask; });
    // An answer without a pending wait is ignored.
    operationPrepare.Dispatch();
    var clock = System.Diagnostics.Stopwatch.StartNew();
    await operationPrepare.Wait("unanswered", TimeSpan.FromMilliseconds(50), CancellationToken.None);
    Check(clock.ElapsedMilliseconds >= 40, "An unanswered prepare frame waits for its bound");
    answered = true;
    clock.Restart();
    await operationPrepare.Wait("answered", TimeSpan.FromSeconds(30), CancellationToken.None);
    Check(clock.ElapsedMilliseconds < 10_000, "The client's answer ends the wait before its bound");
    Check(sent.SequenceEqual(new object[] { "unanswered", "answered" }), "Each wait sends its frame once");
    await operationPrepare.Send("unwaited");
    Check(sent.Last() is "unwaited", "A frame that nobody waits for is sent at once");
    await new OperationPrepare(_ => throw new IOException("The pipe is closed")).Send("lost");
    checks++;
    answered = false;
    using var stop = new CancellationTokenSource();
    var cancelled = operationPrepare.Wait("cancelled", TimeSpan.FromSeconds(30), stop.Token);
    stop.Cancel();
    try { await cancelled; throw new Exception("A cancelled wait returned"); }
    catch (OperationCanceledException) { checks++; }
}
{
    // One operation runs with the given connection and request; steps records what ran and in which order.
    var pointer = new PointerTarget(7, 20, 30, new PointerGesture.Move());
    var steps = new List<string>();
    OperationPrepare Answering(Action? beforeAnswer = null)
    {
        OperationPrepare? operationPrepare = null;
        operationPrepare = new(frame =>
        {
            steps.Add("send " + JsonSerializer.Serialize(frame, WireJson.Options));
            beforeAnswer?.Invoke();
            operationPrepare!.Dispatch();
            return Task.CompletedTask;
        });
        return operationPrepare;
    }
    // The first resolve returns "operation" and the one after the wait returns "current"; the wait runs between
    // "leave" and "enter", where the request has no turn among the helper's operations.
    async Task<string> Run(OperationPrepare? operationPrepare, PointerTarget? target = null, int elapsedMs = 0,
        Action<int>? resolve = null, Action? verify = null, Action? enter = null)
    {
        steps.Clear();
        var resolved = 0;
        return await OperationPrepare.Execute(operationPrepare, "call-1", 5000, () => TimeSpan.FromMilliseconds(elapsedMs),
            CancellationToken.None,
            async wait => { steps.Add("leave"); await wait(); steps.Add("enter"); enter?.Invoke(); },
            () => { steps.Add("resolve"); resolve?.Invoke(resolved); return Task.FromResult(resolved++ == 0 ? "operation" : "current"); },
            operation => { steps.Add("target " + operation); return target; },
            operation => { steps.Add("verify " + operation); verify?.Invoke(); },
            operation => { steps.Add("perform " + operation); return Task.FromResult("result"); });
    }
    string Frame(bool wait, string pointer = "") => """send {"type":"prepare","requestId":"call-1","wait":""" + (wait ? "true" : "false") + pointer + "}";
    var move = ""","pointer":{"x":20,"y":30,"gesture":{"kind":"move"}}""";
    var frame = Frame(true, move);

    Check(await Run(Answering(), pointer) == "result"
        && steps.SequenceEqual(["resolve", "target operation", "leave", frame, "enter", "verify operation", "resolve", "perform current"]),
        "A request with pointer input resolves, waits for the answer to its prepare frame without its turn, then verifies, resolves again and performs");
    Check(await Run(null, pointer) == "result" && steps.SequenceEqual(["resolve", "perform operation"]),
        "A request that did not ask for a prepare frame sends none and reads no target");
    Check(await Run(Answering()) == "result" && steps.SequenceEqual(["resolve", "target operation", Frame(false), "perform operation"]),
        "An operation without a position in its window sends a prepare frame that does not wait");
    Check(await Run(Answering(), pointer, elapsedMs: 4000) == "result"
        && steps.SequenceEqual(["resolve", "target operation", Frame(false, move), "perform operation"]),
        "A request within one second of its deadline sends its prepare frame and does not wait");
    Check(await Run(Answering(), pointer with { Gesture = new PointerGesture.Drag(40, 30, 4000) }) == "result"
        && steps.SequenceEqual(["resolve", "target operation",
            Frame(false, ""","pointer":{"x":20,"y":30,"gesture":{"kind":"drag","toX":40,"toY":30,"durationMs":4000}}"""), "perform operation"]),
        "A gesture that leaves no time to wait sends its prepare frame and does not wait");
    {
        // A client that never answers does not hold an operation that does not wait.
        var unanswered = new List<object>();
        var silent = new OperationPrepare(sent => { unanswered.Add(sent); return Task.CompletedTask; });
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Check(await Run(silent) == "result" && unanswered.Count == 1 && clock.ElapsedMilliseconds < 1000,
            "An operation without pointer input acts without the client's answer");
    }

    try
    {
        await Run(Answering(), pointer, resolve: _ => throw new NativeFailure("INVALID_ARGUMENT", "Coordinates must be inside the observed window"));
        throw new Exception("A refused operation was performed");
    }
    catch (NativeFailure failure)
    {
        Check(failure.Code == "INVALID_ARGUMENT" && steps.SequenceEqual(["resolve"]), "A check that fails in resolve sends no prepare frame");
    }

    var before = new Win32.Rect { Left = 10, Top = 20, Right = 310, Bottom = 220 };
    var current = before;
    try
    {
        await Run(Answering(() => current = before with { Left = 12, Right = 312 }), pointer,
            verify: () => OperationPrepare.RequireUnchanged(before, 96, current, 96));
        throw new Exception("Input was posted to a window that moved");
    }
    catch (NativeFailure failure)
    {
        Check(failure.Code == "WINDOW_CHANGED" && steps.SequenceEqual(["resolve", "target operation", "leave", frame, "enter", "verify operation"]),
            "A window that moves during the wait refuses the operation before input is posted");
    }

    // Another window takes the foreground while the request waits: the check that passed before the wait refuses after it.
    var foreground = true;
    try
    {
        await Run(Answering(() => foreground = false), pointer, resolve: _ =>
        {
            if (!foreground) throw new NativeFailure("FOREGROUND_REQUIRED", "This input needs the target in front");
        });
        throw new Exception("Input was posted to a window that left the foreground");
    }
    catch (NativeFailure failure)
    {
        Check(failure.Code == "FOREGROUND_REQUIRED"
            && steps.SequenceEqual(["resolve", "target operation", "leave", frame, "enter", "verify operation", "resolve"]),
            "A check that fails after the wait refuses the operation before input is posted");
    }

    try
    {
        await Run(Answering(), pointer, enter: () => throw new NativeFailure("USER_ACTIVE", "Recent user input on this PC"));
        throw new Exception("A request that was refused a turn after the wait was performed");
    }
    catch (NativeFailure failure)
    {
        Check(failure.Code == "USER_ACTIVE" && steps.SequenceEqual(["resolve", "target operation", "leave", frame, "enter"]),
            "A request that is refused a turn after the wait checks and posts nothing");
    }
}

var bytes = Encoding.UTF8.GetBytes("你好\nnext\n");
var reader = new FrameReader(new MemoryStream(bytes));
Check(await reader.ReadAsync(7, CancellationToken.None) == "你好", "Frame limits count UTF-8 bytes including newline");
Check(await reader.ReadAsync(5, CancellationToken.None) == "next", "Buffered next frames remain readable");
Check(await reader.ReadAsync(1, CancellationToken.None) is null, "Clean EOF is distinct from a partial frame");
try { await new FrameReader(new MemoryStream(bytes)).ReadAsync(6, CancellationToken.None); throw new Exception("Oversized frame accepted"); }
catch (NativeFailure failure) { Check(failure.Code == "NATIVE_REQUEST_LIMIT", "Oversized UTF-8 frames fail before parsing"); }
try { await new FrameReader(new MemoryStream("partial"u8.ToArray())).ReadAsync(20, CancellationToken.None); throw new Exception("Partial frame accepted"); }
catch (NativeFailure failure) { Check(failure.Code == "INVALID_REQUEST", "Partial EOF is rejected"); }
try { await new FrameReader(new MemoryStream([0xff, 0x0a])).ReadAsync(2, CancellationToken.None); throw new Exception("Invalid UTF-8 accepted"); }
catch (DecoderFallbackException) { checks++; }

Check(TextSelection.Find("😀 first repeat; second repeat", "repeat", "second ", null) == new TextMatch(24, 6), "Offsets use UTF-16 including surrogate pairs");
Refuses(() => TextSelection.Find("repeat repeat", "repeat", null, null), "AMBIGUOUS_TEXT");
Refuses(() => TextSelection.Find("repeat", "other", null, null), "TEXT_NOT_FOUND");
Refuses(() => TextSelection.Find("text", "", null, null), "INVALID_ARGUMENT");
Check(TextSelection.Find("aaaa", "aa", "aa", null) == new TextMatch(2, 2), "Overlapping literal matches retain adjacent context");

var html = HtmlClipboard.Encode("<b>你好😀</b>");
var header = Encoding.UTF8.GetString(html);
int Offset(string name) => int.Parse(header.Split('\n').Single(line => line.StartsWith(name + ':')).Split(':')[1].Trim());
Check(Encoding.UTF8.GetString(html, Offset("StartFragment"), Offset("EndFragment") - Offset("StartFragment")) == "<b>你好😀</b>", "CF_HTML byte offsets preserve Unicode");
Check(Offset("EndHTML") == html.Length - 1, "CF_HTML excludes the terminating NUL");

Keys[] ModifiersForPress(string name, string[] modifiers) => KeyNames.ModifiersForPress(KeyNames.Lookup(name), modifiers);
Check(ModifiersForPress("+", []).Length == 0, "Bare plus has no modifier");
Check(ModifiersForPress("a", ["SHIFT", "Control", "ctrl", "ALT"]).SequenceEqual([Keys.ShiftKey, Keys.ControlKey, Keys.Menu]),
    "Application shortcuts normalize aliases and preserve modifier order");
Check(KeyNames.Modifier("win") == Keys.LWin, "Pointer gestures accept the Win modifier");
foreach (var (spelling, preferred) in new[]
{
    ("KP_1", "Numpad1"), ("numpad_0", "Numpad0"), ("Keypad7", "Numpad7"), ("KP9", "Numpad9"), ("KP_Enter", "NumpadEnter"),
    ("KP_Plus", "NumpadAdd"), ("KP_Minus", "NumpadSubtract"), ("KP_Period", "NumpadDecimal"),
    ("Left", "ArrowLeft"), ("Right", "ArrowRight"), ("Up", "ArrowUp"), ("Down", "ArrowDown"), ("Page_Up", "PageUp"), ("Page_Down", "PageDown"),
    ("Return", "Enter"), ("Esc", "Escape"), ("Delete", "ForwardDelete"), ("Control", "ctrl"), ("plus", "+"), ("minus", "-"),
    ("A", "a"), ("f05", "F5"), ("numlock", "NumLock"),
})
{
    var definition = KeyNames.Lookup(spelling);
    Check(definition.Name == preferred && definition.Code == KeyNames.Lookup(preferred).Code, spelling + " shares its key with " + preferred);
}
Check(KeyNames.Lookup("Numpad1").Code == Keys.NumPad1, "Numpad1 is distinct from the digit row");
Check(KeyNames.Lookup("NumpadEnter") is { Code: Keys.Enter, Extended: true } && !KeyNames.Lookup("Enter").Extended,
    "Only keypad Enter has the extended bit");
foreach (var key in new[] { "r", "l", "d", "a" })
    Refuses(() => ModifiersForPress(key, ["shift", "WIN"]), "UNSUPPORTED");
Refuses(() => ModifiersForPress("Tab", ["alt"]), "UNSUPPORTED");
Refuses(() => ModifiersForPress("Esc", ["control"]), "UNSUPPORTED");
foreach (var name in new[] { "Delete", "ForwardDelete" })
    Refuses(() => ModifiersForPress(name, ["ctrl", "alt"]), "UNSUPPORTED");
Refuses(() => ModifiersForPress("PrintScreen", []), "UNSUPPORTED");
Refuses(() => ModifiersForPress("a", ["fn"]), "UNSUPPORTED");
foreach (var modifier in new[] { "option", "command", "unknown" })
    Refuses(() => ModifiersForPress("a", [modifier]), "INVALID_ARGUMENT");

var button = new AccessibilityNode { ControlType = "Button", Name = "保存", HelpText = "保存当前文档", AutomationId = "saveButton" };
foreach (var details in new[] { false, true })
{
    Check(AccessibilityText.Format(button, "1/2/3", details) == "- [1/2/3] Button \"保存\" helpText=\"保存当前文档\" automationId=\"saveButton\"",
        "Name, HelpText and AutomationId are available in both detail modes");
    Check(AccessibilityText.Format(button with { Enabled = false }, "1/2/3", details) == "- [1/2/3] Button disabled \"保存\" helpText=\"保存当前文档\" automationId=\"saveButton\"",
        "Disabled controls retain RuntimeId and metadata");
    Check(AccessibilityText.Format(new() { ControlType = "Text", Name = "说明" }, "42/-7/9", details) == "- [42/-7/9] Text \"说明\"",
        "Controls without patterns also expose their RuntimeId");
    Check(AccessibilityText.Format(button with { HelpText = "保存" }, "1/2/3", details).Contains("helpText=\"保存\""),
        "Nonempty HelpText is retained even when it equals Name");
    Check(AccessibilityText.Format(button with { HelpText = "", AutomationId = "" }, "1/2/3", details) == "- [1/2/3] Button \"保存\"",
        "Empty optional metadata is omitted");
    Check(AccessibilityText.Format(button with { HelpText = null, AutomationId = null }, "1/2/3", details) == "- [1/2/3] Button \"保存\"",
        "Missing optional metadata is omitted");
}
Check(AccessibilityText.Retain(new() { ControlType = "Group", AutomationId = "toolbar" }), "AutomationId keeps otherwise empty containers visible");
var node = new AccessibilityNode { ControlType = "Edit", Name = "Title", Value = "", HasValue = true, Placeholder = "Title", ValueWritable = "true", Patterns = ["Invoke", "Value", "Text"] };
var text = AccessibilityText.Format(node, "1/2/3", false);
Check(text == "- [1/2/3] Edit valueWritable=true \"Title\" = \"\" placeholder=\"Title\" patterns=[\"Invoke\", \"Value\", \"Text\"]",
    "Rows expose native control and pattern names without action names");
foreach (var controlType in new[] { "Group", "Other", "ListItem", "TreeItem", "TabItem", "Table", "DataGrid" })
    Check(AccessibilityText.Format(new() { ControlType = controlType }, "1/2/3", false) == "- [1/2/3] " + controlType,
        "Formatting preserves distinct Windows control types: " + controlType);
Check(!AccessibilityText.Retain(new() { ControlType = "Other" }), "Empty fallback containers can collapse");
Check(AccessibilityText.Retain(new() { ControlType = "Other", Name = "Custom content" }), "Named fallback containers retain their row");
Check(text.Contains("= \"\" placeholder=\"Title\""), "Empty values and placeholders remain distinct");
Check(AccessibilityText.Format(node, "1/2/3", true) == text, "Both detail modes expose patterns without expanding actions");
var selectionPatterns = new AccessibilityNode { ControlType = "ListItem", Patterns = ["SelectionItem", "ExpandCollapse", "ScrollItem"] };
foreach (var details in new[] { false, true })
{
    var row = AccessibilityText.Format(selectionPatterns, "42/-7/9", details);
    Check(row == "- [42/-7/9] ListItem patterns=[\"SelectionItem\", \"ExpandCollapse\", \"ScrollItem\"]",
        "One control exposes all of its patterns, once per pattern rather than once per action");
    Check(!row.Contains("actions=") && !row.Contains("SelectionItem.Select") && !row.Contains("ExpandCollapse.Collapse"),
        "Neither detail mode includes action lists");
}
Check(!AccessibilityText.Retain(new() { ControlType = "Group" }), "Empty structural containers can collapse");
Check(AccessibilityText.Retain(new() { ControlType = "Group", Patterns = ["Value"] }), "Actionable containers retain their row");
var queryOnly = new AccessibilityNode { ControlType = "Group", Patterns = ["Selection", "Grid", "Table"] };
Check(AccessibilityText.Retain(queryOnly), "Query-only patterns keep otherwise empty containers visible");
Check(AccessibilityText.Format(queryOnly, "1/2/3", false) == "- [1/2/3] Group patterns=[\"Selection\", \"Grid\", \"Table\"]",
    "Query-only patterns are visible without claiming executable actions");
Check(AccessibilityText.Format(new() { ControlType = "Document", Value = "abc", HasValue = true, HasSelection = true, Selection = new(2, 5) }, "1/2/3", false)
    .Contains("selection=unavailable"), "Out-of-range selections do not describe valid text");

// The pattern registry owns both the JSON Schema and the binder; schemas only type values, binders enforce them.
var actionArguments = new Dictionary<string, string?>(StringComparer.Ordinal)
{
    ["Invoke.Invoke"] = null,
    ["Toggle.Toggle"] = null,
    ["SelectionItem.Select"] = null,
    ["SelectionItem.AddToSelection"] = null,
    ["SelectionItem.RemoveFromSelection"] = null,
    ["ExpandCollapse.Expand"] = null,
    ["ExpandCollapse.Collapse"] = null,
    ["ScrollItem.ScrollIntoView"] = null,
    ["Value.SetValue"] = "\"text\"",
    ["RangeValue.SetValue"] = "42.5",
    ["Scroll.Scroll"] = """{"horizontalAmount":"NoAmount","verticalAmount":"LargeIncrement"}""",
    ["Scroll.ScrollHorizontal"] = "\"SmallDecrement\"",
    ["Scroll.ScrollVertical"] = "\"LargeIncrement\"",
    ["Scroll.SetScrollPercent"] = """{"horizontalPercent":50,"verticalPercent":-1}""",
    ["Transform.Move"] = """{"x":10,"y":20.5}""",
    ["Transform.Resize"] = """{"width":800,"height":600}""",
    ["Transform.Rotate"] = "15",
    ["Window.Close"] = null,
    ["Window.SetWindowVisualState"] = "\"Maximized\"",
    ["Dock.SetDockPosition"] = "\"Left\"",
    ["MultipleView.SetCurrentView"] = "2",
    ["VirtualizedItem.Realize"] = null,
    ["SynchronizedInput.StartListening"] = "\"KeyDown\"",
    ["SynchronizedInput.Cancel"] = null,
};
Check(actionArguments.Keys.Order().SequenceEqual(PatternActions.Names(_ => true).Order()),
    "Action schema checks cover every registered action");
Refuses(() => PatternActions.Schema("Missing.Action"), "UNSUPPORTED");

string[] scrollAmounts = ["LargeDecrement", "SmallDecrement", "NoAmount", "LargeIncrement", "SmallIncrement"];
var enumValues = new Dictionary<string, string[]>(StringComparer.Ordinal)
{
    ["Scroll.ScrollHorizontal"] = scrollAmounts,
    ["Scroll.ScrollVertical"] = scrollAmounts,
    ["Scroll.Scroll/horizontalAmount"] = scrollAmounts,
    ["Scroll.Scroll/verticalAmount"] = scrollAmounts,
    ["Window.SetWindowVisualState"] = ["Normal", "Maximized", "Minimized"],
    ["Dock.SetDockPosition"] = ["Top", "Left", "Bottom", "Right", "Fill", "None"],
    ["SynchronizedInput.StartListening"] = ["KeyUp", "KeyDown", "MouseLeftButtonUp", "MouseLeftButtonDown", "MouseRightButtonUp", "MouseRightButtonDown"],
};
var positiveMembers = new HashSet<string>(StringComparer.Ordinal) { "Transform.Resize/width", "Transform.Resize/height" };
var percentMembers = new HashSet<string>(StringComparer.Ordinal) { "Scroll.SetScrollPercent/horizontalPercent", "Scroll.SetScrollPercent/verticalPercent" };

// Registered schemas are reusable JsonSchema instances; structure checks work on serialized copies.
JsonSchema Schema(string action) => PatternActions.Schema(action);
PatternAction RegisteredAction(string action) => PatternActions.Patterns
    .SelectMany(pattern => pattern.Actions).Single(candidate => candidate.Name == action);
JsonObject Serialized(string action) => JsonSerializer.SerializeToNode(Schema(action), WireJson.Options)!.AsObject();
bool SchemaAccepts(string action, string parameters) =>
    Schema(action).Evaluate(WireJson.Parse(parameters), new EvaluationOptions { OutputFormat = OutputFormat.Flag }).IsValid;
string Parameter(string argument) => "{\"argument\":" + argument + "}";
void Accepts(string action, string argument)
{
    Check(SchemaAccepts(action, Parameter(argument)), $"The schema accepts {argument} for {action}");
    Check(PatternActions.Resolve(action, WireJson.Parse(argument)).Invoke is not null, $"The action binds {argument} for {action}");
}
void Rejects(string action, string argument)
{
    Check(!SchemaAccepts(action, Parameter(argument)), $"The schema rejects {argument} for {action}");
    Refuses(() => PatternActions.Resolve(action, WireJson.Parse(argument)), "INVALID_ARGUMENT");
}
void Tolerates(string action, string argument)
{
    Check(SchemaAccepts(action, Parameter(argument)), $"The broad schema accepts {argument} for {action}");
    Refuses(() => PatternActions.Resolve(action, WireJson.Parse(argument)), "INVALID_ARGUMENT");
}
string Member(JsonObject fields, string name, string value)
{
    var changed = fields.DeepClone().AsObject();
    changed[name] = JsonNode.Parse(value);
    return changed.ToJsonString();
}

foreach (var (action, argument) in actionArguments)
{
    var schema = Serialized(action);
    var properties = schema["properties"]?.AsObject();
    var required = schema["required"]?.AsArray();
    Check(schema["type"]?.GetValue<string>() == "object", "Action parameters are one object: " + action);
    Check(schema["description"] is null, "Descriptions stay off the CUA envelope: " + action);
    Check(schema["additionalProperties"]?.GetValue<bool>() == false, "Action parameters reject extra keys: " + action);
    Check(properties is { Count: 1 } && properties.ContainsKey("argument"), "Action parameters contain only the argument: " + action);
    Check(required is not null && required.Count == (argument is null ? 0 : 1), "Argument requirement matches the action grammar: " + action);
    if (argument is null)
    {
        Check(SchemaAccepts(action, "{}"), "A parameter-free action accepts an omitted argument: " + action);
        Accepts(action, "null");
        Rejects(action, "\"text\"");
        Rejects(action, "0");
        continue;
    }
    Accepts(action, argument);
    Check(!SchemaAccepts(action, "{}"), "A required argument cannot be omitted: " + action);
    Refuses(() => PatternActions.Resolve(action, null), "INVALID_ARGUMENT");
    Check(!SchemaAccepts(action, "{\"argument\":" + argument + ",\"extra\":1}"), "Extra parameters are rejected: " + action);
    var argumentSchema = properties!["argument"]!.AsObject();
    switch (argumentSchema["type"]?.GetValue<string>())
    {
        case "string" when enumValues.TryGetValue(action, out var names):
            foreach (var name in names) Accepts(action, JsonValue.Create(name)!.ToJsonString());
            Tolerates(action, "\"NotAnAction\"");
            Rejects(action, "1");
            break;
        case "string":
            Rejects(action, "1");
            Rejects(action, "null");
            Rejects(action, "{}");
            break;
        case "number" when action == "MultipleView.SetCurrentView":
            Accepts(action, "0");
            Accepts(action, "-2147483648");
            Accepts(action, "2147483647");
            Tolerates(action, "1.5");
            Tolerates(action, "2147483648");
            Tolerates(action, "1.0");
            Rejects(action, "\"2\"");
            break;
        case "number":
            Accepts(action, "0");
            Rejects(action, "\"1\"");
            Rejects(action, "{}");
            break;
        case "object":
        {
            var fields = JsonNode.Parse(argument)!.AsObject();
            var members = argumentSchema["properties"]!.AsObject();
            var memberRequired = argumentSchema["required"]!.AsArray().Select(name => name!.GetValue<string>()).ToArray();
            Check(argumentSchema["additionalProperties"]!.GetValue<bool>() == false, "Pair arguments reject extra keys: " + action);
            Check(memberRequired.Order().SequenceEqual(members.Select(member => member.Key).Order()),
                "Pair arguments require exactly their native parameter names: " + action);
            foreach (var member in members)
            {
                var memberSchema = member.Value!.AsObject();
                var memberKey = action + "/" + member.Key;
                var missing = fields.DeepClone().AsObject();
                missing.Remove(member.Key);
                Rejects(action, missing.ToJsonString());
                Rejects(action, Member(fields, "extra", "1"));
                switch (memberSchema["type"]?.GetValue<string>())
                {
                    case "string" when enumValues.TryGetValue(memberKey, out var memberNames):
                        foreach (var name in memberNames)
                            Accepts(action, Member(fields, member.Key, JsonValue.Create(name)!.ToJsonString()));
                        Tolerates(action, Member(fields, member.Key, "\"NotAnAction\""));
                        Rejects(action, Member(fields, member.Key, "1"));
                        break;
                    case "string":
                        Rejects(action, Member(fields, member.Key, "1"));
                        break;
                    case "number" when positiveMembers.Contains(memberKey):
                        Accepts(action, Member(fields, member.Key, "0.5"));
                        Tolerates(action, Member(fields, member.Key, "0"));
                        Tolerates(action, Member(fields, member.Key, "-1"));
                        Rejects(action, Member(fields, member.Key, "\"text\""));
                        break;
                    case "number" when percentMembers.Contains(memberKey):
                        Accepts(action, Member(fields, member.Key, "100"));
                        Accepts(action, Member(fields, member.Key, "-1"));
                        Tolerates(action, Member(fields, member.Key, "101"));
                        Tolerates(action, Member(fields, member.Key, "-2"));
                        Rejects(action, Member(fields, member.Key, "\"text\""));
                        break;
                    case "number":
                        Accepts(action, Member(fields, member.Key, "0"));
                        Rejects(action, Member(fields, member.Key, "\"text\""));
                        break;
                    default:
                        throw new Exception("Unexpected pair member schema: " + memberKey);
                }
            }
            break;
        }
        default:
            throw new Exception("Unexpected action argument schema: " + action);
    }
}

// Descriptions carry the value facts the parsers enforce; enum descriptions reuse the parser's name list.
JsonObject SerializedArgument(string action) => Serialized(action)["properties"]!.AsObject()["argument"]!.AsObject();
string Description(string action, string? member = null) => (member is null ? SerializedArgument(action)
    : SerializedArgument(action)["properties"]!.AsObject()[member]!.AsObject())["description"]!.GetValue<string>();
Check(Description("Value.SetValue") == "Text to set as the element value.", "String arguments describe their accepted text");
Check(Description("RangeValue.SetValue").Contains("Minimum and Maximum") && Description("RangeValue.SetValue").Contains("finite"),
    "Range arguments describe the element's live range and finite numbers");
Check(Description("Transform.Rotate").Contains("clockwise") && Description("Transform.Rotate").Contains("counterclockwise")
    && Description("Transform.Rotate").Contains("finite"), "Rotation describes its sign convention and finite numbers");
foreach (var member in new[] { "width", "height" })
    Check(Description("Transform.Resize", member) == "Pixel dimension; must be positive.",
        "Resize describes the provider's positive pixel requirement: " + member);
foreach (var member in new[] { "x", "y" })
    Check(Description("Transform.Move", member).Contains("Screen coordinate") && Description("Transform.Move", member).Contains("finite"),
        "Move describes finite screen coordinates: " + member);
foreach (var member in new[] { "horizontalPercent", "verticalPercent" })
    Check(Description("Scroll.SetScrollPercent", member).Contains("0 to 100") && Description("Scroll.SetScrollPercent", member).Contains("-1")
        && Description("Scroll.SetScrollPercent", member).Contains("NoScroll"),
        "Scroll percentages describe the 0..100 range and NoScroll: " + member);
Check(Description("MultipleView.SetCurrentView") == "A 32-bit integer element view ID.",
    "View selection describes its 32-bit integer parse");
foreach (var (key, names) in enumValues)
{
    var slash = key.IndexOf('/');
    var action = slash < 0 ? key : key[..slash];
    var description = Description(action, slash < 0 ? null : key[(slash + 1)..]);
    foreach (var name in names) Check(description.Contains(name), "Enum descriptions reuse the parser's exact names: " + key + " -> " + name);
    Check(description.Contains("case-sensitive"), "Enum descriptions state case sensitivity: " + key);
}
Check(Description("Window.SetWindowVisualState") == "Accepted values: Normal, Maximized, Minimized (case-sensitive).",
    "Window state describes the exact visual states");

// Registered schemas are stable instances; mutating serialized copies cannot change them or their siblings.
var mutated = SerializedArgument("Scroll.ScrollHorizontal");
mutated["description"] = "mutated";
Check(Description("Scroll.ScrollHorizontal") != "mutated", "The registered schema keeps its description");
Check(ReferenceEquals(Schema("Scroll.ScrollHorizontal"), Schema("Scroll.ScrollHorizontal")),
    "Repeated queries return the registered schema instance");
Check(ReferenceEquals(Schema("Scroll.ScrollHorizontal"), RegisteredAction("Scroll.ScrollHorizontal").ParameterSchema),
    "Queries return the action's registered schema");
Check(Description("Scroll.ScrollVertical") != "mutated", "Actions sharing an enum parser keep their own descriptions");
var pairMutated = SerializedArgument("Transform.Resize");
pairMutated["properties"]!.AsObject()["width"]!.AsObject()["description"] = "mutated";
Check(Description("Transform.Resize", "width") != "mutated" && Description("Transform.Resize", "height") == "Pixel dimension; must be positive.",
    "Pair members keep their registered descriptions");

// NativeServer serializes { id, result } with WireJson.Options, so a registered schema must stay a plain object there.
var reply = JsonSerializer.SerializeToUtf8Bytes(new { id = "schema", result = (object)Schema("Transform.Resize") }, WireJson.Options);
var payload = JsonNode.Parse(reply)!.AsObject();
var envelope = payload["result"]!.AsObject();
Check(payload["id"]!.GetValue<string>() == "schema", "The response envelope keeps the request id");
Check(payload.Count == 2 && envelope["type"]!.GetValue<string>() == "object", "The response result is the schema object");
foreach (var metadata in new[] { "Root", "BaseUri", "$id", "$schema" })
    Check(!envelope.ContainsKey(metadata), "The response result carries no library metadata: " + metadata);
Check(envelope.ToJsonString() == Serialized("Transform.Resize").ToJsonString(), "The response result matches the registered schema");
var roundtrip = JsonSchema.FromText(envelope.ToJsonString());
var evaluation = new EvaluationOptions { OutputFormat = OutputFormat.Flag };
foreach (var (parameters, accepted) in new[] {
    ("""{"argument":{"width":800,"height":600}}""", true),
    ("""{"argument":{"width":"wide","height":600}}""", false),
})
{
    Check(roundtrip.Evaluate(WireJson.Parse(parameters), evaluation).IsValid == accepted,
        "The roundtripped schema validates like the registered schema: " + parameters);
    Check(Schema("Transform.Resize").Evaluate(WireJson.Parse(parameters), evaluation).IsValid == accepted,
        "The registered schema validates like the response envelope: " + parameters);
}
Check(JsonSerializer.Serialize(roundtrip, WireJson.Options) == JsonSerializer.Serialize(Schema("Transform.Resize"), WireJson.Options),
    "The roundtripped schema serializes to the registered JSON");

// Every registry schema stays deliberately broad: value types, named fields, and annotations, never value constraints.
var schemaKeywords = new HashSet<string>(StringComparer.Ordinal) { "type", "properties", "required", "additionalProperties", "description" };
void Broad(JsonObject schema, string position)
{
    foreach (var keyword in schema)
    {
        Check(schemaKeywords.Contains(keyword.Key), "Broad schemas avoid refined keywords: " + position + "." + keyword.Key);
        switch (keyword.Key)
        {
            case "type":
                Check(keyword.Value!.GetValue<string>() is "object" or "string" or "number" or "null",
                    "Broad schemas use plain value types: " + position);
                break;
            case "properties":
                foreach (var member in keyword.Value!.AsObject()) Broad(member.Value!.AsObject(), position + "." + member.Key);
                break;
            case "required":
                Check(keyword.Value!.AsArray().All(name => name is not null), "Broad schemas name required fields: " + position);
                break;
            case "additionalProperties":
                Check(keyword.Value!.GetValue<bool>() == false, "Broad object schemas reject unlisted fields: " + position);
                break;
            case "description":
                Check(keyword.Value is JsonValue text && text.GetValueKind() == JsonValueKind.String
                    && text.GetValue<string>().Length > 0, "Action descriptions are non-empty text: " + position);
                break;
        }
    }
    if (schema["type"]?.GetValue<string>() == "object")
        Check(schema["properties"] is JsonObject && schema["required"] is JsonArray, "Broad object schemas name their fields: " + position);
    // Value constraints live in descriptions, so every string or number value must describe its accepted values.
    if (schema["type"]?.GetValue<string>() is "string" or "number")
        Check(schema["description"] is JsonValue description && description.GetValueKind() == JsonValueKind.String,
            "Broad value schemas describe their accepted values: " + position);
}
foreach (var action in actionArguments.Keys) Broad(Serialized(action), action);
Console.WriteLine($"{checks} portable CUA checks passed");
