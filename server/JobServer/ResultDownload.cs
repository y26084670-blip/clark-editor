using System.Security.Cryptography;
using System.Text.Json;

namespace Clark.JobServer;

public sealed record DownloadManifest(string Id, string Status, JobFile[] Files);

public static class ResultDownload
{
    private const string Manifest = "delivery.json";
    public static bool Finished(string status) => status is "COMPLETED" or "FAILED" or "TERMINATED";

    // Capture once, after MPI has exited. The same bytes must remain available on a second download.
    public static async Task Capture(string root, JobRecord job)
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
        if (File.Exists(log)) await AddFile(log, "output3XX/calculation.log");
        if (!paths.Contains("output3XX/_summary_out.txt") || !paths.Contains("input3XX/general.txt"))
            throw new InvalidDataException("Нет исходных данных или итоговой сводки.");
        JobWorkspace.WriteJson(Path.Combine(root, Manifest), new DownloadManifest(job.Id, job.Status, entries.ToArray()));

        async Task AddFile(string source, string destination)
        {
            if (!JobWorkspace.ValidFile(destination) || !paths.Add(destination))
                throw new InvalidDataException("Некорректный путь в результатах.");
            await using var file = File.OpenRead(source);
            var digest = Convert.ToHexStringLower(await SHA256.HashDataAsync(file));
            entries.Add(new(destination, file.Length, digest));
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
        var relative = file.Path == "output3XX/calculation.log" ? "calculation.log" : file.Path;
        string path = root;
        foreach (var segment in relative.Split('/'))
        {
            path = Path.Combine(path, segment);
            if (File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint)) return Results.NotFound();
        }
        var stream = File.OpenRead(path);
        if (stream.Length != file.Size)
        {
            stream.Dispose();
            return Results.Conflict(new { message = "Изменился размер файла на сервере." });
        }
        return Results.Stream(stream, "application/octet-stream", enableRangeProcessing: true);
    }
}
