using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Clark.JobServer;

public sealed record JobFile(string Path, long Size, string Sha256);
public sealed record UploadManifest(string ClientId, string Name, JobFile[] Files, string CalculationType = "solver");

public static class JobUpload
{
    public const int MaxBody = 136 * 1024 * 1024;
    public const int MaxManifest = 1024 * 1024;
    public const int MaxFiles = 4096;
    private static readonly SemaphoreSlim Admission = new(1, 1);
    private static InvalidDataException Invalid() => new("Некорректный пакет исходных данных.");

    private static async Task<UploadManifest> Validate(IFormCollection form, string calculationType, CancellationToken token)
    {
        var raw = form["manifest"];
        if (raw.Count != 1 || string.IsNullOrEmpty(raw[0]) || Encoding.UTF8.GetByteCount(raw[0]!) > MaxManifest)
            throw Invalid();
        var info = JsonSerializer.Deserialize<UploadManifest>(raw[0]!, JobWorkspace.Json) ?? throw Invalid();
        if (info.CalculationType != calculationType)
            throw new InvalidDataException("Тип расчёта не соответствует адресу отправки задания.");
        if (!Guid.TryParseExact(info.ClientId, "D", out var guid) || guid == Guid.Empty ||
            info.Name is not {Length: <= 120} || !JobWorkspace.SafePart(info.Name) ||
            info.Files is not {Length: > 0 and <= MaxFiles} || info.Files.Length != form.Files.Count) throw Invalid();
        var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        long total = 0;
        for (int i = 0; i < info.Files.Length; i++)
        {
            var entry = info.Files[i];
            var part = form.Files[i];
            if (entry == null || !JobWorkspace.ValidFile(entry.Path) ||
                !entry.Path.StartsWith("input3XX/", StringComparison.Ordinal) ||
                part.Name != "files" || entry.Size != part.Length || (total += part.Length) > 128L * 1024 * 1024)
                throw Invalid();
            string path = entry.Path.Normalize();
            if (!paths.Add(path) || folders.Contains(path)) throw Invalid();
            for (int j = path.IndexOf('/'); j >= 0; j = path.IndexOf('/', j+1))
            {
                if (paths.Contains(path[..j])) throw Invalid();
                folders.Add(path[..j]);
            }
            await using var input = part.OpenReadStream();
            if (entry.Sha256 != Convert.ToHexStringLower(await SHA256.HashDataAsync(input, token)))
                throw new InvalidDataException("Контрольная сумма файла не совпадает.");
        }
        if (!paths.Contains("input3XX/general.txt") || !paths.Contains("input3XX/conrab.txt")) throw Invalid();
        return info with { ClientId = guid.ToString("D") };
    }

    public static async Task<JobRecord> Receive(HttpRequest request, JobOwner owner,
        JobRepository repo, JobWorkspace workspace, SolverDiscovery solver, string calculationType, CancellationToken token)
    {
        if (!request.HasFormContentType || request.ContentLength > MaxBody) throw Invalid();
        var form = await request.ReadFormAsync(token);
        var info = await Validate(form, calculationType, token);
        await Admission.WaitAsync(token);
        try
        {
            JobRecord Existing(JobRecord job)
            {
                var saved = JsonSerializer.Deserialize<UploadManifest>(
                    File.ReadAllText(Path.Combine(workspace.DirectoryFor(job), "upload.json")), JobWorkspace.Json);
                if (job.CalculationType != calculationType || saved?.CalculationType != calculationType ||
                    saved.Name != info.Name || !saved.Files.SequenceEqual(info.Files))
                    throw new InvalidDataException("Идентификатор уже использован для других данных.");
                return job;
            }

            var previous = repo.FindByClient(owner.Id, info.ClientId);
            if (previous != null) return Existing(previous);
            var candidate = workspace.NewJob(owner, info.ClientId, info.Name) with { CalculationType = calculationType };
            workspace.Create(candidate);
            var root = workspace.DirectoryFor(candidate);
            try
            {
                for (int i = 0; i < info.Files.Length; i++)
                {
                    var path = Path.Combine(root, info.Files[i].Path);
                    Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                    await using var target = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                    await form.Files[i].CopyToAsync(target, token);
                    await target.FlushAsync(token);
                }
                OmCalculation.ValidateInput(root, calculationType, solver);
                JobWorkspace.WriteJson(Path.Combine(root, "upload.json"), info);
                // Keep the admission-time snapshot private, separate from mutable job state and delivery files.
                if (owner.Station != null) JobWorkspace.WriteJson(Path.Combine(root, "station.json"), owner.Station);
                JobWorkspace.WriteJson(Path.Combine(root, "job.json"), candidate);
            }
            catch
            {
                // Only this request owns the new directory, and no job can be running in it.
                Directory.Delete(root, recursive: true);
                throw;
            }
            // Publication in SQLite is the last step. A partial upload can never run.
            if (repo.Enqueue(candidate)) return candidate;
            return Existing(repo.FindByClient(owner.Id, info.ClientId)!);
        }
        finally { Admission.Release(); }
    }
}
