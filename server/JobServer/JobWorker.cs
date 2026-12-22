using Microsoft.Data.Sqlite;

namespace Clark.JobServer;

public sealed class JobWorker(JobRepository repository, JobWorkspace workspace, SolverDiscovery discovery,
    JobServerOptions options, ISolverRunner runner, ILogger<JobWorker> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Lan) return;

        // Держим блокировку при восстановлении и до записи исхода последнего запуска.
        using var owner = new FileStream(Path.Combine(workspace.Root, "worker.lock"),
            FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        await JobRecovery.ReconcileAsync(repository, workspace, stoppingToken);
        if (!options.AcceptJobs) return;

        // Run once as the service account, before the first heartbeat. Never consume a job for this check.
        var probe = Path.Combine(AppContext.BaseDirectory, "Test-ClarkPowerShell.ps1");
        if (runner is SolverRunner windows && File.Exists(probe))
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(8));
            try
            {
                int code = windows.CheckPowerShell(probe, timeout.Token);
                if (code != 0) logger.LogWarning("Проверка PowerShell для ClarkJobWorker завершилась с кодом {Code}", code);
            }
            catch (Exception ex) when (!stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning(ex, "Не удалось проверить запуск PowerShell для ClarkJobWorker");
            }
        }

        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        var heartbeat = HeartbeatAsync(lifetime.Token);
        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                var state = discovery.Read();
                var job = state is { Available: true, Version: not null }
                    ? repository.ClaimNext(state.Version) : null;
                if (job is null)
                {
                    await Task.Delay(TimeSpan.FromSeconds(1), stoppingToken);
                    continue;
                }

                await RunOneAsync(job, stoppingToken);
            }
        }
        finally
        {
            await lifetime.CancelAsync();
            await heartbeat;
        }
    }

    private async Task RunOneAsync(JobRecord job, CancellationToken token)
    {
        int? exitCode = null;
        bool terminated = false;
        string message;
        try
        {
            logger.LogInformation("Начало расчёта {JobId} ({CalculationType})", job.Id, job.CalculationType);
            exitCode = await runner.RunAsync(job, token);
            terminated = exitCode == unchecked((int)0xC000013A); // STATUS_CONTROL_C_EXIT
            message = terminated ? "Выполнение прервано." : job.CalculationType == "modelica"
                ? $"Код завершения OM-клиента {exitCode}." : $"Код завершения Решателя: {exitCode}.";
        }
        catch (InvalidDataException ex) when (job.CalculationType == "modelica")
        {
            logger.LogWarning(ex, "Задание OM {JobId} отклонено перед запуском", job.Id);
            message = "Проверьте исходные данные и установку модели OM на сервере.";
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested)
        {
            terminated = true;
            message = "Выполнение прервано при остановке службы.";
            logger.LogWarning("Остановлено дерево процессов задания {JobId}", job.Id);
        }
        catch (Exception ex)
        {
            logger.LogError(ex, "Ошибка выполнения задания {JobId}", job.Id);
            message = "Не удалось выполнить расчёт. Подробности в журнале службы.";
        }

        // Финализация не отменяется вместе с расчётом. Если она не удалась,
        // оставляем RUNNING для восстановления и не берём следующее задание.
        await JobCompletion.CompleteAsync(repository, workspace, job, exitCode, terminated, message);
    }

    private async Task HeartbeatAsync(CancellationToken token)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10));
        try
        {
            do
            {
                try { repository.Heartbeat(); }
                catch (SqliteException ex) { logger.LogError(ex, "Не удалось обновить состояние службы."); }
            } while (await timer.WaitForNextTickAsync(token));
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
    }
}
