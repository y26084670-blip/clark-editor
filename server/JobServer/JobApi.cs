using System.Text.Json;

namespace Clark.JobServer;

public static class JobApi
{
    public static void MapJobApi(this WebApplication app)
    {
        var repo = app.Services.GetRequiredService<JobRepository>();
        var workspace = app.Services.GetRequiredService<JobWorkspace>();
        var options = app.Services.GetRequiredService<JobServerOptions>();
        var solver = app.Services.GetRequiredService<SolverDiscovery>();
        var identity = app.Services.GetRequiredService<IJobIdentity>();
        var registration = (identity as CaddyGateway)?.Registration;
        var api = app.MapGroup("/api");
        static IResult Error(int status, string message) => Results.Json(new { message }, statusCode: status);
        api.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "no-store";
            http.Response.Headers.XContentTypeOptions = "nosniff";
            var request = http.Request;
            if (!request.IsHttps) return Error(403, "Требуется HTTPS.");
            if (!HttpMethods.IsGet(request.Method) &&
                (request.Headers["X-Clark-Request"] != "1" ||
                 (request.Headers.TryGetValue("Sec-Fetch-Site", out var site) && site != "same-origin") ||
                 (request.Headers.TryGetValue("Origin", out var origin) &&
                  !string.Equals(origin, "https://" + request.Host.Value, StringComparison.OrdinalIgnoreCase))))
                return Error(403, "Запрос отклонён.");
            var owner = options.Lan ? identity.Resolve(http) : null;
            if (!request.Path.Equals("/api/capabilities"))
            {
                if (owner == null) return Error(403, "Доступ к очереди не разрешён.");
                // A stale tab must not send a new job or fetch files on behalf of the next class.
                var hasContext = request.Headers.TryGetValue("X-Clark-Context", out var supplied);
                if (owner.Context == null ? hasContext : supplied.Count != 1 || supplied[0] != owner.Context)
                    return Results.Json(new
                    {
                        code = "context_changed",
                        message = "Рабочее место или занятие изменилось. Обновите список заданий."
                    }, statusCode: 409);
            }
            http.Items[typeof(JobOwner)] = owner;
            try { return await next(context); }
            catch (Exception ex) when (ex is InvalidDataException or JsonException or BadHttpRequestException)
            {
                return Error(ex is BadHttpRequestException bad ? bad.StatusCode : 400,
                    ex is InvalidDataException ? ex.Message : "Некорректный пакет данных.");
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or Microsoft.Data.Sqlite.SqliteException)
            {
                app.Logger.LogError(ex, "Job storage is unavailable");
                return Error(503, "Файлы задания или очередь временно недоступны.");
            }
        });

        var monitor = registration == null ? null : new JobMonitor(repo, workspace, app.Logger);
        if (registration != null) monitor!.Map(api, registration);

        static JobOwner Owner(HttpContext c) => (JobOwner)c.Items[typeof(JobOwner)]!;
        object Public(JobRecord job) => new
        {
            job.Id, job.ClientId, job.Name, job.CalculationType, job.Status, job.SubmittedAt, job.StartedAt,
            job.FinishedAt, job.ExitCode, job.Message, job.SolverVersion, job.ReceivedAt,
            position = job.Status == "QUEUED" ? repo.QueuePosition(job.Id) : null
        };

        IResult Capabilities(HttpContext http, JobOwner? owner, bool admin = false)
        {
            var state = solver.Read();
            bool online = options.Lan && repo.IsWorkerOnline();
            bool? isServerHost = http.Items[typeof(WorkstationMatch)] is WorkstationMatch peer ? peer.IsServerHost : false;
            bool authorized = owner != null;
            string[] omModels = authorized && state.Available ? solver.OmModels() : [];
            return Results.Json(new
            {
                accessMode = identity.AccessMode,
                registrationState = BrowserRegistration.State(http),
                monitorAvailable = monitor != null && authorized && BrowserRegistration.State(http) == "server",
                adminPanelAvailable = registration != null && isServerHost == true,
                isServerHost,
                serverName = admin ? Environment.MachineName : null,
                serverVersion = admin ? typeof(JobApi).Assembly.GetName().Version!.ToString(3) : null,
                station = owner?.Station is { } place
                    ? new { place.Room, place.Name, place.Lesson, context = owner.Context } : null,
                deployment = options.Deployment, solverInstalled = state.Installed, solverVersion = state.Version,
                solverAvailable = state.Available, queueAvailable = online, serverCalculationEnabled = options.AcceptJobs,
                omAvailable = omModels.Length > 0, omModels,
                authorized, canSubmit = authorized && options.AcceptJobs && state.Available && online,
                readyCount = owner != null ? repo.ReadyCount(owner.Id) : 0
            });
        }
        api.MapGet("/capabilities", (HttpContext http) => Capabilities(http, http.Items[typeof(JobOwner)] as JobOwner));
        registration?.Map(app, http => Capabilities(http, options.Lan ? identity.Resolve(http) : null, admin: true));
        api.MapGet("/jobs", (HttpContext http, int? limit, int? offset) =>
        {
            if (limit is < 1 or > 100 || offset is < 0) return Error(400, "Недопустимый диапазон заданий.");
            return Results.Json(repo.List(Owner(http).Id, limit ?? 100, offset ?? 0).Select(Public).ToArray());
        });
        async Task<IResult> Submit(HttpContext http, string calculationType)
        {
            if (!options.AcceptJobs || !repo.IsWorkerOnline() || !solver.Read().Available)
                return Error(503, "Сервер временно не принимает задания.");
            var job = await JobUpload.Receive(http.Request, Owner(http), repo, workspace, solver,
                calculationType, http.RequestAborted);
            return Results.Json(Public(job));
        }
        api.MapPost("/jobs", Task<IResult> (HttpContext http) => Submit(http, "solver"));
        // Older JobServers ignore extra JSON fields. A separate route prevents
        // a Modelica request from being accepted there as a direct solver job.
        api.MapPost("/jobs/modelica", Task<IResult> (HttpContext http) => Submit(http, "modelica"));
        IResult Result(HttpContext http, string id, int? index)
        {
            if (monitor != null && !monitor.BeginDownload(http, id))
                return Error(409, "Задание удаляется с сервера.");
            var job = repo.Get(Owner(http).Id, id);
            if (job == null) return Results.NotFound();
            if (!ResultDownload.Finished(job.Status)) return Error(409, "Расчёт ещё не завершён.");
            var root = workspace.DirectoryFor(job);
            var manifest = ResultDownload.Read(root, job);
            if (index == null) return Results.Json(manifest);
            if (index < 0 || index >= manifest.Files.Length) return Results.NotFound();
            return ResultDownload.Download(root, manifest.Files[index.Value]);
        }
        api.MapGet("/jobs/{id}/manifest", (HttpContext ctx, string id) => Result(ctx, id, null));
        api.MapGet("/jobs/{id}/files/{index:int}", (HttpContext ctx, string id, int index) => Result(ctx, id, index));
        api.MapPost("/jobs/{id}/receipt", (HttpContext ctx, string id) =>
            repo.Receipt(Owner(ctx).Id, id) ? Results.NoContent() : Results.NotFound());
    }
}
