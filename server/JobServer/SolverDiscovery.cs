using System.Text.Json;
using System.Text.RegularExpressions;

namespace Clark.JobServer;

public sealed class JobServerOptions
{
    public string Deployment { get; set; } = "internet";
    public bool ServerCalculationEnabled { get; set; }
    public Dictionary<string, string> Groups { get; set; } = new();
    public bool Lan => Deployment == "lan";
    public bool AcceptJobs => Lan && ServerCalculationEnabled;
}

public sealed record SolverState(bool? Installed, string? Version, bool Available);

public sealed class SolverDiscovery(string appRoot)
{
    public string AppRoot { get; } = Path.GetFullPath(appRoot);
    public string Launcher => Path.Combine(AppRoot, "commands", "Invoke-ClarkSolver.ps1");
    public string OmLauncher => Path.Combine(AppRoot, "commands", "Invoke-ClarkOM.ps1");

    // Enumerate only installed packages. A missing or broken optional package
    // must not disable ordinary jobs or a different working model.
    public string[] OmModels()
    {
        var commands = Path.Combine(AppRoot, "commands");
        var models = Path.Combine(AppRoot, "models");
        try
        {
            if (!RegularDirectory(commands) || !RegularDirectory(models) ||
                !new[] { "Invoke-ClarkOM.ps1", "Invoke-ClarkCircuit.ps1", "ClarkOM.psm1",
                    "New-ClarkOMReport.ps1", "om-report.html" }.All(name => RegularFile(commands, name)))
                return [];
            return Directory.EnumerateDirectories(models).Where(IsOmPackage)
                .Select(path => Path.GetFileName(path)!).Order(StringComparer.Ordinal).ToArray();
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { return []; }
    }

    private static bool RegularDirectory(string path) => Directory.Exists(path) &&
        !File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint);

    private static bool RegularFile(string folder, string relative)
    {
        var parts = relative.Split('/', '\\');
        if (!parts.All(JobWorkspace.SafePart)) return false;
        foreach (var part in parts[..^1])
        {
            folder = Path.Combine(folder, part);
            if (!RegularDirectory(folder)) return false;
        }
        var file = Path.Combine(folder, parts[^1]);
        return File.Exists(file) && !File.GetAttributes(file).HasFlag(FileAttributes.ReparsePoint);
    }

    private static bool IsOmPackage(string directory)
    {
        // ClarkOM.psm1 performs the full package and checksum verification at launch.
        bool Binary(JsonElement item) => item.ValueKind == JsonValueKind.Object &&
            item.TryGetProperty("executable", out var exe) && exe.GetString() is { } file &&
            file.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) && RegularFile(directory, file) &&
            item.TryGetProperty("initFile", out var xml) && xml.GetString() is { } init && RegularFile(directory, init);
        try
        {
            var name = Path.GetFileName(directory);
            if (!OmCalculation.ValidToken(name) || !RegularDirectory(directory) ||
                !RegularFile(directory, "model.json")) return false;
            var model = OmCalculation.ReadObject(Path.Combine(directory, "model.json"));
            if (model.GetProperty("model").GetString() != name ||
                model.GetProperty("schema").GetString() != "clark-om-model/2" ||
                model.GetProperty("platform").GetString() != "windows-x86_64") return false;
            return model.TryGetProperty("variants", out var variants)
                ? variants.ValueKind == JsonValueKind.Array && variants.GetArrayLength() > 0 && variants.EnumerateArray().All(Binary)
                : Binary(model);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or InvalidDataException
            or JsonException or KeyNotFoundException or InvalidOperationException or ArgumentException) { return false; }
    }

    public SolverState Read()
    {
        string? version = null;
        bool? installed = null;
        try
        {
            var attrs = File.GetAttributes(AppRoot);
            installed = true;
            if (!attrs.HasFlag(FileAttributes.Directory) || attrs.HasFlag(FileAttributes.ReparsePoint))
                return new(true, null, false);
            var meta = ReadJson("version.json");
            var value = meta.GetProperty("version").GetString();
            if (meta.GetProperty("product").GetString() != "clark.app" ||
                meta.GetProperty("schemaVersion").GetInt32() != 1 || value is null ||
                !Regex.IsMatch(value, @"^[0-9]+\.[0-9]+\.[0-9]+$")) return new(true, null, false);
            version = value;
            var runtime = ReadJson("config/runtime.json");
            string? mpi = runtime.GetProperty("mpiexec").GetString();
            bool valid = runtime.GetProperty("schemaVersion").GetInt32() == 2 &&
                runtime.GetProperty("mpiRanks").GetInt32() > 0 &&
                runtime.GetProperty("continueAfterError").ValueKind is JsonValueKind.True or JsonValueKind.False &&
                !string.IsNullOrWhiteSpace(mpi) && File.Exists(Path.GetFullPath(mpi, AppRoot)) &&
                File.Exists(Launcher) && new[] {
                    "runtime/bin/clark3XX32.exe", "runtime/bin/clark3XX64.exe",
                    "runtime/bin/libjulia.dll", "solver/run/_run_mpi_win_app.cmd",
                    "solver/real32/lib/julia/sys.dll", "solver/real64/lib/julia/sys.dll"
                }.All(relative => File.Exists(Path.Combine(AppRoot, relative)));
            return new(true, version, valid);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return new(installed ?? false, version, false);
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException or JsonException or
            KeyNotFoundException or InvalidOperationException or FormatException or ArgumentException or NotSupportedException)
        {
            return new(installed, version, false);
        }
    }

    private JsonElement ReadJson(string relative)
    {
        var path = Path.Combine(AppRoot, relative);
        if (new FileInfo(path).Length > 65536) throw new InvalidDataException("Слишком большой файл конфигурации.");
        return JsonSerializer.Deserialize<JsonElement>(File.ReadAllText(path));
    }
}
