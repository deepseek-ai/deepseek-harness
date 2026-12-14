using System.IO;
using System.Security.Cryptography;
using System.Text;
using Vortice.D3DCompiler;

namespace DeepSeek.Cua.Animations;

internal sealed record BorderShaders(ReadOnlyMemory<byte> Vertex, ReadOnlyMemory<byte> Pixel)
{
    // Device teardown releases the D3D12 pipeline. The bytecode lives for the animator process.
    internal static readonly Lazy<BorderShaders> Shared = new(Load);

    private static BorderShaders Load()
    {
        static string Source(string name)
        {
            using var stream = typeof(BorderShaders).Assembly.GetManifestResourceStream(name)
                ?? throw new InvalidDataException($"Missing embedded shader resource {name}");
            using var reader = new StreamReader(stream);
            return reader.ReadToEnd();
        }

        var source = Source("WindowBorder.Kernel").Replace("#include \"BorderColor.h\"", Source("WindowBorder.Color"));
        var local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
        var directory = string.IsNullOrEmpty(local) ? null : Path.Combine(local, "DeepSeekHarness", "cua", "shaders");
        return new(LoadShader(source, "borderVertex", "vs_5_0", directory),
                   LoadShader(source, "borderFragment", "ps_5_0", directory));
    }

    internal static ReadOnlyMemory<byte> LoadShader(string source, string entry, string profile, string? directory)
    {
        const ShaderFlags flags = ShaderFlags.OptimizationLevel3;
        const string filename = "Border.hlsl";
        ReadOnlyMemory<byte> Compile() => Compiler.Compile(source, entry, filename, profile, flags);
        if (directory is null) return Compile();

        using var hash = SHA256.Create();
        var inputs = Encoding.UTF8.GetBytes($"{filename}\0{entry}\0{profile}\0{(int)flags}\0{source}");
        var key = BitConverter.ToString(hash.ComputeHash(inputs)).Replace("-", "");
        var path = Path.Combine(directory, key + ".bin");
        try
        {
            using var file = new BinaryReader(File.OpenRead(path));
            // Each cache entry contains a SHA-256 checksum followed by the compiled shader.
            if (file.BaseStream.Length is > 32 and <= 1024 * 1024)
            {
                var checksum = file.ReadBytes(32);
                var bytes = file.ReadBytes((int)file.BaseStream.Length - 32);
                if (hash.ComputeHash(bytes).SequenceEqual(checksum)) return bytes;
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // A cache miss or an inaccessible cache still permits drawing from source.
        }

        var compiled = Compile().ToArray();
        var temporary = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            Directory.CreateDirectory(directory);
            using (var file = new BinaryWriter(File.Open(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None)))
            {
                file.Write(hash.ComputeHash(compiled));
                file.Write(compiled);
            }
            if (File.Exists(path)) File.Replace(temporary, path, null);
            else File.Move(temporary, path);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // A competing writer or read-only cache does not invalidate the bytecode in memory.
        }
        finally
        {
            try { File.Delete(temporary); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                // An inaccessible temporary file is never used for a cache hit.
            }
        }
        return compiled;
    }
}
