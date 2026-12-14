namespace Clark.JobServer;

internal static class JobRecovery
{
    internal static async Task ReconcileAsync(JobRepository repository, JobWorkspace workspace,
        CancellationToken token)
    {
        foreach (var job in repository.Running())
        {
            token.ThrowIfCancellationRequested();
            // При аварии Windows закрывает Job Object и останавливает все дочерние
            // процессы. Дождёмся освобождения унаследованного дескриптора журнала.
            var log = Path.Combine(workspace.DirectoryFor(job), "calculation.log");
            for (int attempt = 0; File.Exists(log); attempt++)
            {
                try
                {
                    using var released = File.Open(log, FileMode.Open, FileAccess.Read, FileShare.None);
                    break;
                }
                catch (IOException) when (attempt < 30)
                {
                    await Task.Delay(TimeSpan.FromSeconds(1), token);
                }
            }

            // CompleteAsync сначала проверяет уже сохранённый итог попытки.
            // Отсутствие итога не является разрешением на повторный расчёт.
            await JobCompletion.CompleteAsync(repository, workspace, job, null, true,
                "Служба перезапущена до подтверждения завершения расчёта.");
        }
    }
}
