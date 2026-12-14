using System.IO;
using DeepSeek.Cua.Animations;

internal static class ShaderCacheChecks
{
    internal static void Run(Action<bool, string> check)
    {
        var directory = Directory.CreateTempSubdirectory("cua-shaders-");
        try
        {
            const string shader = "float4 pixel() : SV_Target { return 1; }";
            byte[] Load(string source) => BorderShaders.LoadShader(source, "pixel", "ps_5_0", directory.FullName).ToArray();

            var first = Load(shader);
            var entry = directory.GetFiles().Single();
            var marker = new DateTime(2001, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            File.SetLastWriteTimeUtc(entry.FullName, marker);
            check(Load(shader).SequenceEqual(first) && File.GetLastWriteTimeUtc(entry.FullName) == marker,
                "A fresh shader load reuses the saved bytecode");
            check(!Load(shader.Replace("return 1", "return 0")).SequenceEqual(first) && directory.GetFiles().Length == 2,
                "A change in the expanded shader source compiles a new entry");

            var corrupted = File.ReadAllBytes(entry.FullName);
            corrupted[corrupted.Length - 1] ^= 1;
            File.WriteAllBytes(entry.FullName, corrupted);
            check(Load(shader).SequenceEqual(first) && !File.ReadAllBytes(entry.FullName).SequenceEqual(corrupted),
                "A damaged cache entry is recompiled and replaced");
            check(BorderShaders.LoadShader(shader, "pixel", "ps_5_0", entry.FullName).ToArray().SequenceEqual(first),
                "An inaccessible cache still returns compiled bytecode");
        }
        finally { directory.Delete(recursive: true); }
    }
}
