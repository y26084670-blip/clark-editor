using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Clark.JobServer;

public sealed record DownloadManifest(string Id, string Status, JobFile[] Files);

public static class ResultDownload
{
    private const string Manifest = "delivery.json";
    public static bool Finished(string status) => status is "COMPLETED" or "FAILED" or "TERMINATED";

    private static string Resolve(string root, string relative)
    {
        string path = root;
        foreach (var segment in relative.Split('/'))
        {
            path = Path.Combine(path, segment);
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
                throw new InvalidDataException("Ссылка в результатах задания.");
        }
        return path;
    }

    private static async Task<JobFile> Describe(string source, string destination)
    {
        await using var file = File.OpenRead(source);
        var digest = Convert.ToHexStringLower(await SHA256.HashDataAsync(file));
        return new(destination, file.Length, digest);
    }

    // Both run.json and the embedded copy in the report contain the absolute task path.
    // Keep originals with the worker and hash the downloadable copies only.
    private const string PublicRun = "om-public-run.json";
    private const string PublicReport = "om-public-report.html";
    private static bool CopyReport(string source, string target)
    {
        const string marker = "<script type=\"application/json\" id=\"payload\">";
        if (new FileInfo(source).Length > 64 * 1024 * 1024) return false;
        string html = File.ReadAllText(source);
        int start = html.IndexOf(marker, StringComparison.Ordinal);
        if (start < 0) return false;
        start += marker.Length;
        int end = html.IndexOf("</script>", start, StringComparison.Ordinal);
        if (end < 0 || JsonNode.Parse(html[start..end]) is not JsonObject payload ||
            payload["run"] is not JsonObject run) return false;
        run["task"] = ".";
        // The default JSON encoder escapes HTML delimiters inside the script element.
        string temp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
        File.WriteAllText(temp, html[..start] + payload.ToJsonString() + html[end..]);
        File.Move(temp, target, true);
        return true;
    }

    internal static async Task<JobFile[]?> CaptureOm(string root)
    {
        // Read a single run selected by the installed OM launcher. Never enumerate outputOM.
        try
        {
            JsonObject ReadJson(string relative)
            {
                if (!JobWorkspace.ValidFile(relative)) throw new InvalidDataException();
                using var stream = File.OpenRead(Resolve(root, relative));
                if (stream.Length > 4 * 1024 * 1024) throw new InvalidDataException();
                return JsonNode.Parse(stream, documentOptions: new() { AllowDuplicateProperties = false })
                    as JsonObject ?? throw new InvalidDataException();
            }

            const string latest = "outputOM/latest.json";
            var pointer = ReadJson(latest);
            var name = (string?)pointer["directory"];
            string prefix = $"outputOM/{name}/";
            if ((int?)pointer["schema"] != 1 || !JobWorkspace.ValidFile(prefix + "run.json")) return null;
            var run = ReadJson(prefix + "run.json");
            var client = ReadJson(prefix + "client-success.json");
            var result = ReadJson(prefix + "results.json");
            string? table = (string?)result["dataFile"];
            int? steps = (int?)result["grid"]?["steps"];
            if ((int?)run["schema"] != 1 || (bool?)run["complete"] != true ||
                (int?)run["server_exit"] != 0 || (int?)run["client_exit"] != 0 ||
                (int?)client["schema"] != 1 || (bool?)client["complete"] != true ||
                steps is not (>= 0 and <= 1000000) || (int?)run["grid"]?["steps"] != steps ||
                (int?)client["endpoints"] != steps + 1 ||
                (string?)result["schema"] != "clark-result-channels/1" || (bool?)result["complete"] != true ||
                (string?)result["fieldRunId"] != name || result["channels"] is not JsonArray { Count: > 0 } ||
                table == null || !JobWorkspace.OmTable(table) || table.Equals("iterations.tsv", StringComparison.OrdinalIgnoreCase) ||
                table.Equals("dynamic-probes.tsv", StringComparison.OrdinalIgnoreCase))
                return null;

            run["task"] = ".";
            JobWorkspace.WriteJson(Path.Combine(root, PublicRun), run);
            var files = new List<JobFile>();
            foreach (string file in new[] { "results.json", "client-success.json", table, "run.json" })
            {
                var info = await Describe(Resolve(root, file == "run.json" ? PublicRun : prefix + file), prefix + file);
                if (info.Size == 0) return null;
                files.Add(info);
            }
            foreach (string file in new[] { "iterations.tsv", "dynamic-probes.tsv", "field-prot-iter.txt",
                         "field-timing.txt", "field-_summary_out.txt", "report.html" })
            {
                if (!File.Exists(Path.Combine(root, prefix + file))) continue;
                string path = Resolve(root, prefix + file);
                if (file == "report.html")
                {
                    if (!CopyReport(path, Path.Combine(root, PublicReport))) continue;
                    path = Resolve(root, PublicReport);
                }
                files.Add(await Describe(path, prefix + file));
            }
            files.Add(await Describe(Resolve(root, latest), latest));
            return files.ToArray();
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException
            or JsonException or InvalidOperationException or FormatException or ArgumentException or OverflowException)
        {
            // Invalid or incomplete OM output fails this job and must not stop the queue.
            return null;
        }
    }

    // Capture once, after MPI has exited. The same bytes must remain available on a second download.
    public static async Task Capture(string root, JobRecord job, JobFile[]? channels = null)
    {
        var entries = new List<JobFile>();
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var traversal = new EnumerationOptions
        {
            AttributesToSkip = FileAttributes.ReparsePoint,
            RecurseSubdirectories = true, IgnoreInaccessible = false
        };
        foreach (string folder in new[] { "input3XX", "output3XX" })
        {
            string target = Path.Combine(root, folder);
            if (File.GetAttributes(target).HasFlag(FileAttributes.ReparsePoint))
                throw new InvalidDataException("Ссылка вместо каталога задания.");
            foreach (var source in Directory.EnumerateFiles(target, "*", traversal).Order(StringComparer.Ordinal))
            {
                string relative = Path.GetRelativePath(root, source).Replace(Path.DirectorySeparatorChar, '/');
                await AddFile(source, relative);
            }
        }
        var log = Path.Combine(root, "calculation.log");
        if (job.CalculationType == "modelica")
        {
            // The OM process log includes server-local paths and stays with the worker.
            if (job.Status == "COMPLETED") entries.AddRange(channels ?? throw new InvalidDataException());
        }
        else if (File.Exists(log)) await AddFile(log, "output3XX/calculation.log");
        if (!paths.Contains("output3XX/_summary_out.txt") || !paths.Contains("input3XX/general.txt"))
            throw new InvalidDataException("Нет исходных данных или итоговой сводки.");
        JobWorkspace.WriteJson(Path.Combine(root, Manifest), new DownloadManifest(job.Id, job.Status, entries.ToArray()));

        async Task AddFile(string source, string destination)
        {
            if (!JobWorkspace.ValidFile(destination) || !paths.Add(destination))
                throw new InvalidDataException("Некорректный путь в результатах.");
            entries.Add(await Describe(source, destination));
        }
    }

    public static DownloadManifest Read(string root, JobRecord job)
    {
        using var stream = File.OpenRead(Path.Combine(root, Manifest));
        var info = JsonSerializer.Deserialize<DownloadManifest>(stream, JobWorkspace.Json);
        if (info?.Id != job.Id || info.Status != job.Status)
            throw new InvalidDataException("Недоступен список файлов результата.");
        return info;
    }

    public static IResult Download(string root, JobFile file)
    {
        if (!JobWorkspace.ValidFile(file.Path)) return Results.NotFound();
        string relative = file.Path.Split('/') switch
        {
            ["output3XX", "calculation.log"] => "calculation.log",
            ["outputOM", _, "run.json"] => PublicRun,
            ["outputOM", _, "report.html"] => PublicReport,
            _ => file.Path
        };
        string path;
        try { path = Resolve(root, relative); }
        catch (InvalidDataException) { return Results.NotFound(); }
        var stream = File.OpenRead(path);
        if (stream.Length != file.Size)
        {
            stream.Dispose();
            return Results.Conflict(new { message = "Изменился размер файла на сервере." });
        }
        return Results.Stream(stream, "application/octet-stream", enableRangeProcessing: true);
    }
}
