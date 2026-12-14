using System.Text;
using System.Text.Json;

namespace Clark.JobServer;

public static class JobCompletion
{
    public static async Task CompleteAsync(JobRepository repository, JobWorkspace workspace, JobRecord job,
        int? exitCode, bool terminated, string message)
    {
        string root = workspace.DirectoryFor(job);
        string record = Path.Combine(root, "job.json");
        var output = Directory.CreateDirectory(Path.Combine(root, "output3XX"));
        string summary = Path.Combine(output.FullName, "_summary_out.txt");
        // A crash between publishing the result manifest and committing SQLite is recoverable.
        var previous = File.Exists(record)
            ? JsonSerializer.Deserialize<JobRecord>(await File.ReadAllTextAsync(record), JobWorkspace.Json) : null;
        if (previous?.Id == job.Id && ResultDownload.Finished(previous.Status))
        {
            await Publish(previous);
            return;
        }
        // Every accepted request starts in its own new directory, without uploaded results.
        bool fresh = File.Exists(summary) && new FileInfo(summary).Length > 0;
        string status = terminated ? "TERMINATED" : exitCode == 0 && fresh ? "COMPLETED" : "FAILED";
        string reason = status switch
        {
            "COMPLETED" => "Расчёт завершён.",
            "TERMINATED" => string.IsNullOrWhiteSpace(message) ? "Расчёт прерван." : message,
            _ when exitCode == 0 => "Решатель пропустил задание или не создал итоговую сводку.",
            _ => string.IsNullOrWhiteSpace(message) ? $"Код завершения Решателя {exitCode}." : message
        };
        reason = reason.Replace('\r', ' ').Replace('\n', ' ').Trim();
        if (reason.Length > 500) reason = reason[..500];
        var completed = job with { Status = status, ExitCode = exitCode, Message = reason, FinishedAt = DateTimeOffset.UtcNow };
        // Preserve the first 2D marker required by readers. Only the server copy is annotated.
        string temp = Path.Combine(root, $"summary-{Guid.NewGuid():N}.tmp");
        await using (var writer = new StreamWriter(temp, false, new UTF8Encoding(false)))
        {
            using var reader = fresh ? new StreamReader(summary) : null;
            var first = reader?.ReadLine();
            if (first?.StartsWith("***", StringComparison.Ordinal) == true && first.Contains("2D"))
            {
                await writer.WriteLineAsync(first);
                first = null;
            }
            await writer.WriteLineAsync($"STATUS = {status}");
            if (status != "COMPLETED") await writer.WriteLineAsync($"REASON = {reason}");
            await writer.WriteLineAsync($"RUN_ID = {job.Id}");
            await writer.WriteLineAsync($"Завершение UTC = {completed.FinishedAt:O}");
            await writer.WriteLineAsync($"Код завершения = {exitCode?.ToString() ?? "не получен"}");
            if (first != null) await writer.WriteLineAsync(first);
            if (reader != null)
            {
                while (await reader.ReadLineAsync() is { } line) await writer.WriteLineAsync(line);
            }
        }
        File.Move(temp, summary, true);
        JobWorkspace.WriteJson(record, completed);
        await Publish(completed);

        async Task Publish(JobRecord final)
        {
            await ResultDownload.Capture(root, final);
            repository.Finish(job.Id, final.Status, final.ExitCode, final.Message ?? "");
        }
    }
}
