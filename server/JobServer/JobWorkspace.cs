using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Clark.JobServer;

public sealed class JobWorkspace(string root)
{
    public string Root { get; } = Path.GetFullPath(root);
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public void Initialize()
    {
        Directory.CreateDirectory(Root);
        CheckDirectory(Root);
    }

    private static void CheckDirectory(string directory)
    {
        if (File.GetAttributes(directory).HasFlag(FileAttributes.ReparsePoint))
            throw new InvalidDataException("Ссылки в рабочих каталогах не допускаются.");
    }

    // Only opaque identifiers are part of the server pathname, never a client path or a Windows account.
    public JobRecord NewJob(JobOwner owner, string clientId, string name)
    {
        var id = Guid.NewGuid().ToString("N");
        string user = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(owner.Id)))[..12];
        var now = DateTimeOffset.UtcNow;
        string folder = Path.Combine(now.ToString("yyyyMMdd-HHmmss-fff", System.Globalization.CultureInfo.InvariantCulture),
            owner.GroupCode, $"U{user}-T{id}");
        return new(id, owner.Id, owner.GroupCode, clientId, name, folder, "QUEUED", now,
            null, null, null, null, null, null);
    }

    public string DirectoryFor(JobRecord job)
    {
        var directory = Path.GetFullPath(job.RelativePath, Root);
        if (!directory.StartsWith(Path.TrimEndingDirectorySeparator(Root) + Path.DirectorySeparatorChar,
                StringComparison.OrdinalIgnoreCase) || !Path.GetFileName(directory).EndsWith("-T" + job.Id, StringComparison.Ordinal))
            throw new InvalidDataException("Некорректный рабочий каталог.");
        return directory;
    }

    public void Create(JobRecord job)
    {
        var target = DirectoryFor(job);
        if (Directory.Exists(target)) throw new IOException("Попытка уже существует.");
        string part = Root;
        foreach (var segment in job.RelativePath.Split(Path.DirectorySeparatorChar))
        {
            part = Path.Combine(part, segment);
            Directory.CreateDirectory(part);
            CheckDirectory(part);
        }
    }

    public static void WriteJson<T>(string file, T value)
    {
        string temporary = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        {
            JsonSerializer.Serialize(stream, value, Json);
            stream.Flush(true);
        }
        File.Move(temporary, file, overwrite: true);
    }

    private static readonly Regex Reserved = new(
        @"^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³]) *(?:\.|$)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

    public static bool SafePart(string part) =>
        part.Length is > 0 and <= 240 && part.Trim() == part && !part.EndsWith('.') &&
        !part.Any(c => c < 32 || "<>:\"\\/|?*".Contains(c)) && !Reserved.IsMatch(part);

    public static bool ValidFile(string path)
    {
        if (string.IsNullOrEmpty(path) || path.Length > 240) return false;
        string[] parts = path.Split('/');
        return parts.Length is >= 2 and <= 12 && parts.All(SafePart) &&
            parts[0] is "input3XX" or "output3XX" &&
            !Regex.IsMatch(path, @"\.(exe|com|bat|cmd|ps1|dll|vbs|js|lnk|msi|scr|hta)$",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    }
}
