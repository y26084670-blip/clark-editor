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
