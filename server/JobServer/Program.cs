using Clark.JobServer;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Server.IIS;

// The pending version of JobServer checks the live queue before its own installation.
// Never load the host, create a database or reconcile unfinished jobs in this mode.
if (args.FirstOrDefault() == "--check-idle")
{
    try
    {
        if (args.Length != 2 || !Path.IsPathFullyQualified(args[1]))
            throw new InvalidDataException("Укажите полный путь к существующей базе queue.sqlite.");
        bool idle = JobRepository.IsQueueIdle(args[1]);
        Console.WriteLine(idle ? "Очередь свободна."
            : "Есть ожидающие или выполняющиеся задания. Обновление отложено.");
        Environment.ExitCode = idle ? 0 : 3;
    }
    catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException
        or Microsoft.Data.Sqlite.SqliteException or ArgumentException or NotSupportedException)
    {
        Console.Error.WriteLine($"Ошибка проверки очереди: {ex.Message}");
        Environment.ExitCode = 2;
    }
    return;
}

// Read-only preflight for the installer and for the administrator before replacing a live table.
if (args.FirstOrDefault() == "--check-workstations")
{
    try
    {
        if (args.Length != 2) throw new InvalidDataException("Укажите один файл таблицы рабочих мест.");
        WorkstationDirectory.ValidateFile(args[1]);
        Console.WriteLine("Структура таблицы рабочих мест проверена. Профили браузеров регистрируются в мастере.");
    }
    catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException
        or System.Text.Json.JsonException or ArgumentException or NotSupportedException)
    {
        Console.Error.WriteLine($"Ошибка таблицы рабочих мест: {ex.Message}");
        Environment.ExitCode = 2;
    }
    return;
}

bool worker = args.Contains("--worker", StringComparer.Ordinal);
bool caddy = args.Contains("--caddy", StringComparer.Ordinal);
if (caddy && worker) throw new InvalidOperationException("Run the API and worker in separate processes.");
var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args.Where(a => a is not ("--worker" or "--caddy")).ToArray(),
    ContentRootPath = AppContext.BaseDirectory
});
var options = builder.Configuration.GetSection("JobServer").Get<JobServerOptions>() ?? new();
if (options.Deployment is not ("lan" or "internet"))
    throw new InvalidOperationException("JobServer.Deployment must be lan or internet.");
if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException("CLARK requires a Windows installation.");
var volume = Path.GetPathRoot(AppContext.BaseDirectory)!;
var workspace = new JobWorkspace(Path.Combine(volume, "CLARK-Server", "jobs"));
var repository = new JobRepository(Path.Combine(workspace.Root, "queue.sqlite"));
var solver = new SolverDiscovery(Path.Combine(volume, "clark.app"));
builder.Services.AddSingleton(options);
builder.Services.AddSingleton(workspace);
builder.Services.AddSingleton(repository);
builder.Services.AddSingleton(solver);

if (options.Lan)
{
    workspace.Initialize();
    repository.Initialize();
}

if (worker)
{
    // A separate Windows service owns child processes. Restarting the HTTP host cannot interrupt a job.
    var host = Host.CreateApplicationBuilder(new HostApplicationBuilderSettings
        { ContentRootPath = AppContext.BaseDirectory, Args = [] });
    host.Services.AddWindowsService(s => s.ServiceName = "ClarkJobWorker");
    host.Services.AddSingleton(repository);
    host.Services.AddSingleton(workspace);
    host.Services.AddSingleton(solver);
    host.Services.AddSingleton(options);
    host.Services.AddSingleton<ISolverRunner, SolverRunner>();
    host.Services.AddHostedService<JobWorker>();
    await host.Build().RunAsync();
    return;
}

CaddyGateway? gateway = null;
if (caddy)
{
    var registrations = builder.Configuration["Caddy:AccessMode"] == "workstation"
        ? new RegistrationStore(Path.Combine(workspace.Root, "registrations.sqlite")) : null;
    gateway = new CaddyGateway(options, builder.Configuration, store: registrations);
    builder.Services.AddSingleton<IJobIdentity>(gateway);
    builder.Services.AddWindowsService(s => s.ServiceName = "ClarkJobApi");
    builder.WebHost.ConfigureKestrel(server =>
    {
        server.Listen(System.Net.IPAddress.Loopback, 5180);
        server.RequestHeaderEncodingSelector = CaddyGateway.HeaderEncoding;
        server.Limits.MaxRequestBodySize = JobUpload.MaxBody;
    });
    Environment.SetEnvironmentVariable("ASPNETCORE_TEMP", workspace.Root);
}
else
{
    builder.Services.AddSingleton<IJobIdentity, WindowsIdentityService>();
    builder.Services.Configure<IISServerOptions>(o => o.MaxRequestBodySize = JobUpload.MaxBody);
}

builder.Services.Configure<FormOptions>(o =>
{
    o.MultipartBodyLengthLimit = JobUpload.MaxBody;
    o.ValueLengthLimit = JobUpload.MaxManifest;
    o.ValueCountLimit = JobUpload.MaxFiles + 1;
});
var app = builder.Build();
if (gateway != null)
{
    app.Use(gateway.InvokeAsync);
}
else
{
    // Existing IIS installations still serve their own Editor at the site root.
    app.UseDefaultFiles();
    app.UseStaticFiles(new StaticFileOptions
    {
        ServeUnknownFileTypes = true, DefaultContentType = "application/octet-stream",
        OnPrepareResponse = ctx => ctx.Context.Response.Headers.XContentTypeOptions = "nosniff"
    });
}
app.MapJobApi();
await app.RunAsync();
