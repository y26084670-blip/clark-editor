using System.Buffers;
using System.Text;
using System.Text.Unicode;
using Microsoft.AspNetCore.Http.Features;

namespace Clark.JobServer;

// The existing personal endpoints never accept an administrator's key in lieu
// of job ownership. These additional endpoints are local to the workstation host.
internal sealed class JobMonitor(JobRepository repo, JobWorkspace workspace, ILogger logger)
{
    private sealed record DeleteSelection(string[]? Ids);
    private const int ChunkSize = 64 * 1024;
    private static readonly Encoding Oem = CodePagesEncodingProvider.Instance.GetEncoding(866)!;
    private readonly Dictionary<string, int> readers = new();
    private readonly HashSet<string> removing = new();
    private readonly object gate = new();

    private static bool ValidId(string? id) => id is { Length: 32 } && id.All(char.IsAsciiHexDigitLower);
    private static IResult Invalid() => Results.BadRequest(new { message = "Проверьте параметры запроса монитора." });

    internal void Map(RouteGroupBuilder api, BrowserRegistration registration)
    {
        var group = api.MapGroup("/jobs/monitor");
        group.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            var req = http.Request;
            if (req.Headers["X-Clark-Request"] != "1" ||
                (req.Headers.TryGetValue("Sec-Fetch-Site", out var site) && site != "same-origin") ||
                ((HttpMethods.IsPost(req.Method) || req.Headers.ContainsKey("Origin")) &&
                 !string.Equals(req.Headers.Origin, "https://" + req.Host.Value, StringComparison.OrdinalIgnoreCase)) ||
                !registration.IsAdministrator(http))
                return Results.Json(new { code = "monitor_denied", message = "Нет доступа к монитору сервера." }, statusCode: 403);
            return await next(context);
        });
        group.MapGet("", (int? limit, int? offset) => List(limit ?? 50, offset ?? 0));
        group.MapGet("/{id}/log", (string id, long? offset) => Output(id, offset, iterations: false));
        group.MapGet("/{id}/iterations", (string id, long? offset) => Output(id, offset, iterations: true));
        group.MapPost("/delete", Task<IResult> (HttpContext http) => Delete(http));
    }

    private IResult List(int limit, int offset)
    {
        if (limit is < 1 or > 100 || offset < 0) return Invalid();
        var (page, running, queued) = repo.MonitorPage(limit + 1, offset);
        object Describe(JobRecord job, int index)
        {
            // Use the immutable station identity at admission, even after a lesson change.
            var seat = job.Owner.Split(':');
            bool station = seat.Length == 4 && seat[0] is "STATION" or "SERVER";
            return new
            {
                job.Id, job.Name, job.Status, job.CalculationType, job.SubmittedAt, job.StartedAt,
                job.FinishedAt, job.ExitCode, job.Message, job.SolverVersion, job.ReceivedAt,
                room = station ? seat[1] : null, station = station ? seat[2] : null, lesson = station ? seat[3] : null,
                position = job.Status == "QUEUED" ? (int?)offset + index + (running == null ? 1 : 0) : null
            };
        }
        return Results.Json(new
        {
            jobs = page.Take(limit).Select(Describe).ToArray(),
            running = running == null ? null : Describe(running, 0), queuedCount = queued, hasNext = page.Count > limit
        });
    }

    private IResult Output(string id, long? offset, bool iterations)
    {
        if (!ValidId(id) || offset < 0) return Invalid();
        var job = repo.FindForMonitor(id);
        if (job == null) return Results.NotFound();
        try
        {
            // Only the two server-selected files are readable. The solver creates
            // output3XX during the run, so check the extra directory on every poll.
            string directory = workspace.CheckedDirectoryFor(job);
            if (iterations)
            {
                directory = Path.Combine(directory, "output3XX");
                var attributes = File.GetAttributes(directory);
                if (!attributes.HasFlag(FileAttributes.Directory) || attributes.HasFlag(FileAttributes.ReparsePoint))
                    return Results.NotFound();
            }
            string path = Path.Combine(directory, iterations ? "prot-iter.txt" : "calculation.log");
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                return Results.NotFound();
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            long length = stream.Length;
            bool reset = offset > length;
            long start = reset || offset == null ? Math.Max(0, length - ChunkSize) : offset.Value;
            int count = (int)Math.Min(length - start, ChunkSize);
            var buffer = new byte[count];
            stream.Position = start;
            count = stream.ReadAtLeast(buffer, count, throwOnEndOfStream: false);
            // The first tail may begin inside a UTF-8 code point. Do not lose a
            // split final character: request its bytes again with the next poll.
            ReadOnlySpan<byte> bytes = buffer.AsSpan(0, count);
            if (start > 0 && (reset || offset == null))
            {
                int skip = 0;
                while (skip < Math.Min(bytes.Length, 3) && (bytes[skip] & 0xC0) == 0x80) skip++;
                bytes = bytes[skip..];
            }
            bool more = count == ChunkSize && start + count < length;
            int pending = more || job.Status == "RUNNING" ? IncompleteSuffix(bytes) : 0;
            bytes = bytes[..^pending];
            // The Julia protocol is UTF-8. Only the console stream mixes encodings.
            string text = iterations ? Encoding.UTF8.GetString(bytes) : DecodeConsole(bytes);
            bool truncated = start > 0 && (reset || offset == null);
            return Results.Json(new { text, next = start + count - pending, more, reset, truncated });
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            // Both the log and the first iteration can appear after the job is claimed.
            return Results.Json(new { text = "", next = 0, more = false, reset = offset > 0 });
        }
    }

    private static int IncompleteSuffix(ReadOnlySpan<byte> bytes)
    {
        if (bytes.IsEmpty || bytes[^1] < 0x80) return 0;
        int last = bytes.Length - 1;
        while (last > 0 && last > bytes.Length - 4 && (bytes[last] & 0xC0) == 0x80) last--;
        if (Rune.DecodeFromUtf8(bytes[last..], out _, out _) != OperationStatus.NeedMoreData) return 0;
        // A final OEM letter can resemble a UTF-8 prefix. Only defer it on a
        // plausible UTF-8 line, regardless of earlier OEM diagnostics.
        int line = bytes[..last].LastIndexOfAny((byte)'\r', (byte)'\n') + 1;
        return Utf8.IsValid(bytes[line..last]) ? bytes.Length - last : 0;
    }

    private static string DecodeConsole(ReadOnlySpan<byte> bytes)
    {
        if (Utf8.IsValid(bytes)) return Encoding.UTF8.GetString(bytes);
        // cmd.exe may emit an OEM 866 error (for example, chcp) directly
        // before the UTF-8 launcher. Preserve CR, LF and byte offsets exactly.
        var result = new StringBuilder(bytes.Length);
        while (!bytes.IsEmpty)
        {
            int end = bytes.IndexOfAny((byte)'\r', (byte)'\n');
            var line = end < 0 ? bytes : bytes[..(end + 1)];
            result.Append((Utf8.IsValid(line) ? Encoding.UTF8 : Oem).GetString(line));
            bytes = bytes[line.Length..];
        }
        return result.ToString();
    }

    // Results.Stream opens the response after the endpoint returns. Keep its
    // read lease until the HTTP server has finished the actual file transfer.
    internal bool BeginDownload(HttpContext http, string id)
    {
        lock (gate)
        {
            if (removing.Contains(id)) return false;
            readers[id] = readers.GetValueOrDefault(id) + 1;
        }
        http.Response.OnCompleted(() =>
        {
            lock (gate)
            {
                if (--readers[id] == 0) readers.Remove(id);
            }
            return Task.CompletedTask;
        });
        return true;
    }

    private async Task<IResult> Delete(HttpContext http)
    {
        if (!http.Request.HasJsonContentType() || http.Request.ContentLength > 8192) return Invalid();
        var limit = http.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (limit is { IsReadOnly: false }) limit.MaxRequestBodySize = 8192;
        var ids = (await http.Request.ReadFromJsonAsync<DeleteSelection>(http.RequestAborted))?.Ids;
        if (ids is not { Length: >= 1 and <= 100 } || !ids.All(ValidId) || ids.Distinct().Count() != ids.Length)
            return Invalid();
        var deleted = new List<string>();
        var failed = new List<string>();
        foreach (var id in ids)
        {
            http.RequestAborted.ThrowIfCancellationRequested();
            lock (gate)
            {
                if (readers.ContainsKey(id) || !removing.Add(id)) { failed.Add(id); continue; }
            }
            try
            {
                var job = repo.FindForMonitor(id);
                if (job == null || !ResultDownload.Finished(job.Status)) { failed.Add(id); continue; }
                // Finished attempts never re-enter the queue. Keep the row for retry if disk cleanup fails.
                workspace.DeleteFinishedFiles(job);
                if (repo.DeleteFinished(id)) deleted.Add(id);
                else failed.Add(id);
            }
            catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException
                or Microsoft.Data.Sqlite.SqliteException)
            {
                logger.LogWarning(ex, "Не удалось удалить задание {JobId}", id);
                failed.Add(id);
            }
            finally { lock (gate) removing.Remove(id); }
        }
        return Results.Json(new { deleted, failed });
    }
}
