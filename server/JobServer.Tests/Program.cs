using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Clark.JobServer;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

// Run with dotnet run --project server/JobServer.Tests.
// All data, including the test solver, is confined to a fresh temporary directory.
var root = Directory.CreateTempSubdirectory("clark-queue-");
int checks = 0;
void Check(bool valid, string description)
{
    if (!valid) throw new InvalidOperationException(description);
    Console.WriteLine($"PASS {++checks}: {description}");
}

// Run the same preflight as the installer, without starting either Windows service.
static int CheckIdle(string path)
{
    var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("DOTNET_HOST_PATH") ?? "dotnet")
    {
        ArgumentList = { typeof(JobRepository).Assembly.Location, "--check-idle", path },
        UseShellExecute = false
    };
    using var check = Process.Start(start)!;
    check.WaitForExit();
    return check.ExitCode;
}

try
{
    DomainCertificateTests.Run();
    await WorkstationDirectoryTests.Run();
    BrowserRegistrationTests.VerifyStore(root.FullName, Check);
    await OmCalculationTests.RunAsync(root);
    var options = new JobServerOptions { Deployment = "lan", ServerCalculationEnabled = true };
    var workspace = new JobWorkspace(Path.Combine(root.FullName, "clark.jobs"));
    workspace.Initialize();
    var database = Path.Combine(workspace.Root, "queue.sqlite");
    Check(CheckIdle(database) == 2 && !File.Exists(database), "Preflight never creates a missing database");
    Check(CheckIdle("queue.sqlite") == 2, "Preflight rejects relative paths");
    var invalid = Path.Combine(root.FullName, "другая база.sqlite");
    File.WriteAllText(invalid, "damaged");
    Check(CheckIdle(invalid) == 2 && File.ReadAllText(invalid) == "damaged", "Damaged queue blocks installation");
    File.Delete(invalid);
    using (var foreign = new SqliteConnection(new SqliteConnectionStringBuilder
        { DataSource = invalid, Pooling = false }.ToString()))
    {
        foreign.Open();
        using var create = foreign.CreateCommand();
        create.CommandText = "CREATE TABLE jobs (status TEXT)";
        create.ExecuteNonQuery();
    }
    Check(CheckIdle(invalid) == 2, "An unrelated database cannot pass as an empty queue");
    var repository = new JobRepository(database);
    repository.Initialize();
    Check(CheckIdle(database) == 0, "Initialized empty queue permits installation");
    var solver = new SolverDiscovery(Path.Combine(root.FullName, "clark.app"));
    Check(solver.Read() is { Installed: false, Available: false }, "Absent server solver");
    void Install(string name, string content = "")
    {
        var path = Path.Combine(solver.AppRoot, name);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, content);
    }
    Install("version.json", """{"schemaVersion":1,"product":"clark.app","version":"2.01.06"}""");
    Check(solver.Read() is { Installed: true, Available: false }, "Incomplete installation");
    Install("config/runtime.json", """{"schemaVersion":2,"mpiRanks":4,"continueAfterError":true,"mpiexec":"mpi/bin/mpiexec.exe"}""");
    foreach (string file in new[] {
        "mpi/bin/mpiexec.exe", "commands/Invoke-ClarkSolver.ps1", "runtime/bin/libjulia.dll",
        "runtime/bin/clark3XX32.exe", "runtime/bin/clark3XX64.exe", "solver/run/_run_mpi_win_app.cmd",
        "solver/real32/lib/julia/sys.dll", "solver/real64/lib/julia/sys.dll"
    }) Install(file);
    Check(solver.Read() is { Available: true, Version: "2.01.06" }, "Server solver version and required files");

    // Check the production gateway independently of the test identities below.
    const string site = "clark.school.local";
    var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    var settings = new ConfigurationManager
    {
        ["Caddy:ProxySecret"] = secret,
        ["Caddy:ClientRootSha256"] = new string('A', 64),
        ["AllowedHosts"] = site
    };
    var gateway = new CaddyGateway(options, settings);
    async Task<int> GatewayStatus(string? key, string client = "127.0.0.1", string origin = site,
        string scheme = "https", string? certificate = null)
    {
        var request = new DefaultHttpContext();
        request.Connection.RemoteIpAddress = IPAddress.Parse(client);
        request.Request.Host = new HostString(origin);
        request.Request.Headers["X-Forwarded-Proto"] = scheme;
        request.Request.Headers["X-Clark-Proxy"] = key;
        request.Request.Headers["X-Clark-Cert"] = certificate;
        request.Request.Headers["X-Remote-User"] = "student";
        await gateway.InvokeAsync(request, http =>
        {
            if (!http.Request.IsHttps || http.Request.Headers.ContainsKey("X-Clark-Proxy") ||
                gateway.Resolve(http) != null)
                throw new InvalidOperationException("Unexpected principal or proxy settings.");
            http.Response.StatusCode = 204;
            return Task.CompletedTask;
        });
        return request.Response.StatusCode;
    }
    Check(await GatewayStatus(null) == 403, "No direct access to the loopback API");
    Check(await GatewayStatus(new string('F', 64)) == 403, "Reject wrong proxy secret");
    Check(await GatewayStatus(secret, "192.0.2.1") == 403, "Require a local proxy");
    Check(await GatewayStatus(secret, origin: "other.example") == 403, "Require the configured site");
    Check(await GatewayStatus(secret, origin: "localhost") == 403, "Domain site has no localhost alias");
    Check(await GatewayStatus(secret, scheme: "http") == 403, "Require an HTTPS origin");
    Check(await GatewayStatus(secret) == 204, "Public capabilities without a client certificate");
    Check(await GatewayStatus(secret, certificate: "invalid") == 204, "Bad DER and untrusted user names give no identity");

    bool ValidHosts(string hosts, string? certificates = "auto", string access = "workstation")
    {
        var config = new ConfigurationManager
        {
            ["AllowedHosts"] = hosts, ["Caddy:CertificateMode"] = certificates, ["Caddy:AccessMode"] = access,
            ["Caddy:ProxySecret"] = secret, ["Caddy:ClientRootSha256"] = new string('A', 64)
        };
        try { _ = new CaddyGateway(options, config); return true; }
        catch (InvalidOperationException) { return false; }
    }
    Check(ValidHosts("PC-01;localhost") && ValidHosts("localhost") && ValidHosts(site, "external"),
        "Single-label classroom name, localhost alone and legacy external site");
    Check(!ValidHosts(site + ";localhost", null) && !ValidHosts(site + ";localhost", "external")
        && !ValidHosts(site + ";localhost", "auto", "domain") && !ValidHosts(site, "unknown"),
        "Only explicit automatic classroom HTTPS permits localhost as an alias");
    foreach (var hosts in new[] { site, "localhost;localhost", "localhost;" + site, site + ";other",
        site + ";localhost;other", "*;localhost", "192.0.2.1;localhost", "a_b;localhost", "host.;localhost",
        "host:443;localhost", "-host;localhost", new string('a', 64) + ";localhost" })
        Check(!ValidHosts(hosts), $"Reject invalid automatic host list {hosts}");

    var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = root.FullName });
    builder.WebHost.UseUrls("http://127.0.0.1:0");
    builder.Logging.ClearProviders();
    builder.Services.AddSingleton(workspace);
    builder.Services.AddSingleton(repository);
    builder.Services.AddSingleton(solver);
    builder.Services.AddSingleton(options);
    builder.Services.AddSingleton<IJobIdentity, TestIdentity>();
    await using var app = builder.Build();
    // Simulate the transport and principal provided by IIS exclusively on this test host.
    app.Use((HttpContext context, RequestDelegate next) =>
    {
        context.Request.Scheme = "https";
        return next(context);
    });
    app.MapJobApi();
    await app.StartAsync();

    HttpClient Client(string? user, bool markWrites = true)
    {
        var client = new HttpClient { BaseAddress = new Uri(app.Urls.Single()), Timeout = TimeSpan.FromSeconds(15) };
        if (user != null) client.DefaultRequestHeaders.Add("X-Test-Owner", user);
        if (markWrites) client.DefaultRequestHeaders.Add("X-Clark-Request", "1");
        return client;
    }
    using var first = Client("anna");
    using var second = Client("boris");
    using var anonymous = Client(null);
    using var unmarked = Client("anna", false);

    async Task<bool> CanSubmit() =>
        (await first.GetFromJsonAsync<JsonElement>("/api/capabilities")).GetProperty("canSubmit").GetBoolean();
    Check(!await CanSubmit(), "A stopped worker prevents submission");
    await Rejected(first.GetAsync("/api/registration/list"), "No workstation administration on an IIS/domain host");
    await Rejected(first.GetAsync("/api/jobs/monitor"), "No workstation monitor on an IIS/domain host");
    repository.Heartbeat();
    Check(await CanSubmit(), "LAN with a live worker accepts jobs");
    Check(!(await first.GetFromJsonAsync<JsonElement>("/api/capabilities")).GetProperty("isServerHost").GetBoolean(),
        "A loopback transport alone does not mark a domain session as the classroom server");
    options.Deployment = "internet";
    Check(!await CanSubmit(), "An installed solver does not enable public submission");
    await Rejected(first.PostAsync("/api/jobs", Upload()), "Public profile denies submissions");
    options.Deployment = "lan";
    await Rejected(anonymous.GetAsync("/api/jobs"), "No anonymous list access");
    await Rejected(anonymous.PostAsync("/api/jobs", Upload()), "No anonymous submission");
    await Rejected(unmarked.PostAsync("/api/jobs", Upload()), "Write requires X-Clark-Request");
    await Rejected(first.PostAsync("/api/jobs", Upload(badHash: true)), "Checksum mismatch rejected");
    await Rejected(first.PostAsync("/api/jobs", Upload(extra: "input3XX/../escape.txt")), "Parent traversal rejected");
    await Rejected(first.PostAsync("/api/jobs", Upload(extra: "input3XX/GENERAL.txt")), "Duplicate Windows path rejected");
    await Rejected(first.PostAsync("/api/jobs", Upload(extra: "input3XX/run.cmd")), "Executable payload rejected");
    Check(repository.List("anna").Count == 0, "Invalid submissions never enter the queue");

    var clientId = Guid.NewGuid().ToString();
    string a;
    using (var keeper = new SqliteConnection(new SqliteConnectionStringBuilder
        { DataSource = database, Pooling = false }.ToString()))
    {
        keeper.Open();
        // Keep a reader on the initial snapshot so the writer cannot checkpoint the new job.
        using var snapshot = keeper.BeginTransaction(deferred: true);
        using var count = keeper.CreateCommand();
        count.Transaction = snapshot;
        count.CommandText = "SELECT count(*) FROM jobs";
        Check(count.ExecuteScalar() is 0L, "WAL reader sees the original empty queue");
        a = await Submit(first, clientId);
        Check(count.ExecuteScalar() is 0L && CheckIdle(database) == 3,
            "A queued job committed to the live WAL defers installation");
    }
    var retry = await Submit(first, clientId);
    Check(a == retry && repository.List("anna").Count == 1, "Retry after a lost response does not duplicate work");
    await Rejected(first.PostAsync("/api/jobs", Upload(clientId, extra: "input3XX/new.txt")),
        "A reused key cannot replace the original input");
    var b = await Submit(second, clientId);
    var c = await Submit(first);
    Check(a != b && b != c && c != a, "Identical task names and client keys are isolated by owner");
    var list = await first.GetFromJsonAsync<JsonElement>("/api/jobs?limit=1&offset=1");
    Check(list.GetArrayLength() == 1 && list[0].GetProperty("id").GetString() == a,
        "Pagination selects only the requesting owner's jobs");
    await Rejected(first.GetAsync($"/api/jobs/{a}/manifest"), "No results while queued");
    await Rejected(first.PostAsync($"/api/jobs/{a}/receipt", null), "No receipt while queued");

    // Reproduce the 1.4 schema with live queued requests, then start both services again.
    using (var old = new SqliteConnection(new SqliteConnectionStringBuilder
        { DataSource = database, Pooling = false }.ToString()))
    {
        old.Open();
        using var drop = old.CreateCommand();
        drop.CommandText = "ALTER TABLE jobs DROP COLUMN calculation_type";
        drop.ExecuteNonQuery();
    }
    Check(CheckIdle(database) == 3, "Preflight still recognizes a busy pre-OM database");
    var reopened = new JobRepository(database);
    reopened.Initialize();
    repository.Initialize();
    Check(reopened.Get("anna", a)?.CalculationType == "solver" &&
        reopened.Get("boris", b)?.CalculationType == "solver", "Migration preserves older jobs as direct calculations");
    var job = reopened.ClaimNext("2.01.06")!;
    Check(job.Id == a && job.Status == "RUNNING", "Persistent FIFO survives a database reopen");
    Check(repository.ClaimNext("2.01.06") == null, "Another worker cannot claim a second running job");
    var path = workspace.DirectoryFor(job);
    Check(File.ReadAllText(Path.Combine(path, "input3XX", "xapLibFMM", "сталь.txt")) == "material",
        "Nested material data restored byte for byte");
    var output = Directory.CreateDirectory(Path.Combine(path, "output3XX")).FullName;
    File.WriteAllText(Path.Combine(output, "_summary_out.txt"), "Задание: контроль\nФайлы результатов:\n");
    File.WriteAllBytes(Path.Combine(output, "field.h5"), [0, 1, 255]);
    await JobCompletion.CompleteAsync(repository, workspace, job, 0, false, "OK");
    Check(repository.Get("anna", a)?.Status == "COMPLETED", "Zero exit and a fresh summary confirm success");
    await Rejected(second.GetAsync($"/api/jobs/{a}/manifest"), "Cross-owner manifest rejected");
    await Rejected(second.GetAsync($"/api/jobs/{a}/files/0"), "Cross-owner file rejected");
    await Rejected(second.PostAsync($"/api/jobs/{a}/receipt", null), "Cross-owner receipt rejected");
    await Rejected(first.GetAsync($"/api/jobs/{a}/files/99999"), "Unknown file index rejected");
    await VerifyDownload(first, a, "COMPLETED");
    Check(repository.Get("anna", a)?.ReceivedAt == null, "Reading files alone is not delivery confirmation");
    using var ack = await first.PostAsync($"/api/jobs/{a}/receipt", null);
    ack.EnsureSuccessStatusCode();
    var confirmed = repository.Get("anna", a)?.ReceivedAt;
    using var again = await first.PostAsync($"/api/jobs/{a}/receipt", null);
    again.EnsureSuccessStatusCode();
    Check(confirmed != null && confirmed == repository.Get("anna", a)?.ReceivedAt, "Receipt is idempotent");
    await VerifyDownload(first, a, "COMPLETED");
    Check(File.Exists(Path.Combine(output, "field.h5")), "Acknowledged files remain on the server");

    var skipped = repository.ClaimNext("2.01.06")!;
    Check(skipped.Id == b, "Global FIFO preserves ordering between users");
    await JobCompletion.CompleteAsync(repository, workspace, skipped, 0, false, "No summary");
    Check(repository.Get("boris", b)?.Status == "FAILED", "Exit 0 without a summary cannot mark a skipped job successful");
    await VerifyDownload(second, b, "FAILED");
    var stopped = repository.ClaimNext("2.01.06")!;
    Check(CheckIdle(database) == 3 && repository.Get("anna", c)?.Status == "RUNNING",
        "A running job alone blocks installation without recovery or cancellation");
    var partial = Directory.CreateDirectory(Path.Combine(workspace.DirectoryFor(stopped), "output3XX"));
    File.WriteAllBytes(Path.Combine(partial.FullName, "field.h5"), [0, 2]);
    await JobCompletion.CompleteAsync(repository, workspace, stopped, null, true, "Interrupted");
    Check(repository.Get("anna", c)?.Status == "TERMINATED", "Interruption recorded outside the solver");
    await VerifyDownload(first, c, "TERMINATED");
    Check(repository.ClaimNext("2.01.06") == null, "No duplicate or pending items");
    Check(CheckIdle(database) == 0 && repository.ReadyCount("boris") > 0,
        "Finished jobs allow installation including pending receipt, failure and cancellation");
    // A restart reconciles a previous RUNNING job without launching it again.
    // The following two attempts exercise the real worker loop with a stub executable.
    var abandoned = await Submit(first);
    Check(repository.ClaimNext("2.01.06")?.Id == abandoned, "Simulated service interruption during an attempt");
    var failed = await Submit(second);
    var completed = await Submit(first);
    var runner = new TestRunner(workspace);
    using var worker = new JobWorker(reopened, workspace, solver, options, runner, NullLogger<JobWorker>.Instance);
    using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
    await worker.StartAsync(deadline.Token);
    try
    {
        while (repository.Get("anna", completed)?.Status is "QUEUED" or "RUNNING")
        {
            if (worker.ExecuteTask is { IsCompleted: true } stoppedWorker) await stoppedWorker;
            await Task.Delay(20, deadline.Token);
        }
    }
    finally
    {
        await worker.StopAsync(CancellationToken.None);
    }
    Check(repository.Get("anna", abandoned)?.Status == "TERMINATED", "Interrupted job recovered without replay");
    Check(repository.Get("boris", failed)?.Status == "FAILED", "Worker handles a launch failure");
    Check(repository.Get("anna", completed)?.Status == "COMPLETED" &&
          runner.Started.SequenceEqual(new[] { failed, completed }), "The next student can finish after a failed job");
    await VerifyOmSubmission();
    await app.StopAsync();
    await VerifyStationHost(automatic: false);
    await VerifyStationHost(automatic: true);
    if (OperatingSystem.IsWindows()) await VerifyWindowsRunner(solver);
    else Console.WriteLine("SKIP Windows PowerShell and Win32 Job Object checks on this platform.");

    async Task VerifyOmSubmission()
    {
        repository.Heartbeat();
        const string endpoint = "/api/jobs/modelica";
        var caps = await first.GetFromJsonAsync<JsonElement>("/api/capabilities");
        Check(caps.GetProperty("canSubmit").GetBoolean() && !caps.GetProperty("omAvailable").GetBoolean(),
            "The solver remains available without the OM component");
        await Rejected(first.PostAsync(endpoint, Upload(calculationType: "modelica")),
            "OM submission cannot fall back to the solver when OM is missing");
        foreach (var name in new[] { "Invoke-ClarkOM.ps1", "Invoke-ClarkCircuit.ps1", "ClarkOM.psm1",
            "New-ClarkOMReport.ps1", "om-report.html" }) Install("commands/" + name);
        Install("models/circuit/model.json",
            """{"schema":"clark-om-model/2","platform":"windows-x86_64","model":"circuit","executable":"example.exe","initFile":"example.xml"}""");
        Install("models/circuit/example.exe");
        Install("models/circuit/example.xml");
        caps = await first.GetFromJsonAsync<JsonElement>("/api/capabilities");
        Check(caps.GetProperty("omAvailable").GetBoolean() &&
            caps.GetProperty("omModels").EnumerateArray().Single().GetString() == "circuit",
            "OM capabilities identify the installed server model");
        Install("models/broken/model.json", "not-json");
        Install("models/missing/model.json",
            """{"schema":"clark-om-model/2","platform":"windows-x86_64","model":"missing","variants":[{"executable":"unknown.exe","initFile":"example.xml"}]}""");
        Install("models/circuit/model.json",
            """{"schema":"clark-om-model/2","platform":"windows-x86_64","model":"circuit","variants":[{"executable":"example.exe","initFile":"example.xml"}]}""");
        Check(solver.OmModels().SequenceEqual(new[] { "circuit" }),
            "Installed OM variants are recognized independently of broken packages");
        var hidden = await anonymous.GetFromJsonAsync<JsonElement>("/api/capabilities");
        Check(!hidden.GetProperty("omAvailable").GetBoolean() && hidden.GetProperty("omModels").GetArrayLength() == 0,
            "Anonymous users do not receive the model inventory");
        await Rejected(anonymous.PostAsync(endpoint, Upload(calculationType: "modelica")), "No anonymous OM job");
        await Rejected(first.PostAsync(endpoint, Upload()), "OM route requires an explicit calculation type");
        await Rejected(first.PostAsync("/api/jobs", Upload(calculationType: "modelica")), "OM rejected on solver route");
        await Rejected(first.PostAsync("/api/jobs", Upload(calculationType: "import")), "Server rejects local operations");
        await Rejected(first.PostAsync("/api/jobs", Upload(calculationType: "solver", om: true)),
            "An active OM selector cannot run as a solver job");
        await Rejected(first.PostAsync(endpoint, Upload(calculationType: "modelica", om: false)),
            "OM requires an active selector");
        await Rejected(first.PostAsync(endpoint, Upload(calculationType: "modelica", extra: "input3XX/_om-client.json")),
            "OM rejects conflicting selectors");
        await Rejected(first.PostAsync(endpoint, Upload(calculationType: "modelica", real64: false)), "OM requires REAL64");
        Check(CheckIdle(database) == 0, "Invalid OM jobs never enter the queue");

        var directId = await Submit(second);
        var key = Guid.NewGuid().ToString();
        var omId = await Submit(first, key, modelica: true);
        Check(omId == await Submit(first, key, modelica: true), "OM retry uses the same queue item");
        await Rejected(first.PostAsync("/api/jobs", Upload(key, calculationType: "solver", om: true)),
            "An OM request ID cannot be reused for another type even with identical files");
        var listed = (await first.GetFromJsonAsync<JsonElement>("/api/jobs?limit=1"))[0];
        Check(listed.GetProperty("id").GetString() == omId &&
            listed.GetProperty("calculationType").GetString() == "modelica" && listed.GetProperty("position").GetInt32() == 2,
            "Server history includes the calculation type and global queue position");
        var queue = new JobRepository(database);
        queue.Initialize();
        var direct = queue.ClaimNext("2.01.06")!;
        Check(direct.Id == directId && direct.CalculationType == "solver", "Direct request keeps its FIFO position");
        await JobCompletion.CompleteAsync(queue, workspace, direct, 1, false, "Test failure");
        var om = queue.ClaimNext("2.01.06")!;
        Check(om.Id == omId && om.CalculationType == "modelica" && queue.Running().Single().Id == omId,
            "Worker reads the OM type after reopening the shared queue");
        await JobCompletion.CompleteAsync(queue, workspace, om, 1, false, "Test failure");
        Check(CheckIdle(database) == 0, "A failed OM attempt releases the queue");
    }

    async Task VerifyStationHost(bool automatic)
    {
        var config = new ConfigurationManager
        {
            ["Caddy:ProxySecret"] = secret, ["Caddy:AccessMode"] = "workstation", ["AllowedHosts"] = site
        };
        if (automatic)
        {
            config["Caddy:CertificateMode"] = "auto";
            config["AllowedHosts"] = site + ";localhost";
        }
        var file = Path.Combine(root.FullName, "workstations.json");
        void Lesson(string code, string group = "Студенты")
        {
            var stations = new object[] { new { name = "PC01", dns = "ws01.example" },
                                          new { name = "PC02", ip = "192.0.2.2" } };
            var room = new { room = "A101", lesson = code, group, details = "Пример", stations };
            JobWorkspace.WriteJson(file, new { schemaVersion = 1, rooms = new[] { room } });
        }
        Lesson("L01");
        WorkstationDirectory.LinkAddress[] links = [
            new(IPAddress.Parse("fe80::4%17"), "Класс 1", "adapter-A"),
            new(IPAddress.Parse("fe80::4%19"), "Ethernet", "adapter-B")];
        var directory = new WorkstationDirectory(file, () => [IPAddress.Parse("192.0.2.4")], () => links);
        var registrations = new RegistrationStore(Path.Combine(root.FullName, $"registrations-{automatic}.sqlite"));
        var adminKey = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        var keyFile = Path.Combine(root.FullName, "workstation-admin.key");
        File.WriteAllText(keyFile, adminKey);
        var proxy = new CaddyGateway(options, config, directory, registrations, keyFile);
        // Keep destructive monitor tests independent of the domain queue and the other TLS mode.
        var stationWorkspace = new JobWorkspace(Path.Combine(root.FullName, $"station-jobs-{automatic}"));
        stationWorkspace.Initialize();
        var stationQueue = new JobRepository(Path.Combine(stationWorkspace.Root, "queue.sqlite"));
        stationQueue.Initialize();
        var host = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = root.FullName });
        host.Configuration["AllowedHosts"] = config["AllowedHosts"];
        host.WebHost.UseUrls("http://127.0.0.1:0");
        host.WebHost.ConfigureKestrel(server => server.RequestHeaderEncodingSelector = CaddyGateway.HeaderEncoding);
        host.Logging.ClearProviders();
        host.Services.AddSingleton(stationWorkspace);
        host.Services.AddSingleton(stationQueue);
        host.Services.AddSingleton(solver);
        host.Services.AddSingleton(options);
        host.Services.AddSingleton<IJobIdentity>(proxy);
        await using var api = host.Build();
        api.Use(proxy.InvokeAsync);
        // Hold one real file response while an independent administrator request tries to delete it.
        var transfer = (Started: new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously),
                        Resume: new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously));
        api.Use(async (http, next) =>
        {
            if (http.Request.Headers.ContainsKey("X-Test-Hold-File"))
                http.Response.OnStarting(() =>
                {
                    transfer.Started.TrySetResult();
                    return transfer.Resume.Task.WaitAsync(TimeSpan.FromSeconds(10));
                });
            await next();
        });
        api.MapJobApi();
        await api.StartAsync();
        stationQueue.Heartbeat();

        HttpClient Station(string? address, bool trusted = true, string hostname = site)
        {
            var client = new HttpClient(new SocketsHttpHandler
            {
                // This host simulates Caddy over HTTP. Send Secure cookies explicitly.
                UseCookies = false,
                RequestHeaderEncodingSelector = (name, _) => CaddyGateway.HeaderEncoding(name)
            }) { BaseAddress = new Uri(api.Urls.Single()) };
            var h = client.DefaultRequestHeaders;
            h.Host = hostname;
            h.Add("X-Forwarded-Proto", "https");
            if (trusted) h.Add("X-Clark-Proxy", secret);
            if (address != null) h.Add("X-Clark-Peer", address);
            h.Add("X-Clark-Request", "1");
            // Client-supplied names, forwarded addresses and certificate data never choose a workstation.
            h.Add("X-Forwarded-For", "192.0.2.1");
            h.Add("X-Clark-Cert", "bad");
            h.Add("X-Remote-User", "PC01");
            return client;
        }
        static Task<JsonElement> Caps(HttpClient client) => client.GetFromJsonAsync<JsonElement>("/api/capabilities");
        static string Bind(HttpClient client, JsonElement caps)
        {
            var tag = caps.GetProperty("station").GetProperty("context").GetString()!;
            client.DefaultRequestHeaders.Remove("X-Clark-Context");
            client.DefaultRequestHeaders.Add("X-Clark-Context", tag);
            return tag;
        }
        using var untrusted = Station("192.0.2.1", false);
        await Rejected(untrusted.GetAsync("/api/capabilities"), "Peer address alone never replaces gateway validation");
        using var untrustedV6 = Station("fe80::a%17", false);
        await Rejected(untrustedV6.GetAsync("/api/capabilities"), "A scoped address still requires a trusted gateway");
        using var admin = automatic ? Station("::1", hostname: "localhost") : Station("192.0.2.4");
        var enrollment = new BrowserRegistrationTests(admin, adminKey, Check);
        using var pc = Station("192.0.2.1");
        using var other = Station("192.0.2.2");
        await enrollment.VerifyAccess(pc, other);
        var primary = await enrollment.Enroll(pc, "PC01");
        await enrollment.Enroll(other, "PC02");
        using (var local = Station("192.0.2.4"))
        using (var student = Station("192.0.2.1"))
        {
            student.DefaultRequestHeaders.Add("Cookie", primary.Cookie);
            foreach (var endpoint in new[] { local, admin, student })
            {
                var capabilities = await Caps(endpoint);
                Check(capabilities.GetProperty("monitorAvailable").GetBoolean() == (endpoint != student) &&
                    capabilities.GetProperty("adminPanelAvailable").GetBoolean() == (endpoint != student) &&
                    (!capabilities.TryGetProperty("serverName", out var machine) || machine.ValueKind == JsonValueKind.Null),
                    "Monitor is offered only on the server, independently of access to the key");
                Bind(endpoint, capabilities);
            }
            await VerifyMonitor(stationQueue, stationWorkspace, local, admin, student, adminKey, transfer);
            admin.DefaultRequestHeaders.Remove("X-Clark-Context");
        }

        using var scoped = Station("fe80::a%17");
        using var namedLink = Station("fe80::a%Класс 1");
        using var globalV6 = Station("2001:db8::a");
        using var alternateLink = Station("fe80::a%Ethernet");
        foreach (var profile in new[] { scoped, namedLink, globalV6, alternateLink })
            profile.DefaultRequestHeaders.Add("Cookie", primary.Cookie);
        var scopedInfo = await Caps(scoped);
        var scopedTag = Bind(scoped, scopedInfo);
        Check(scopedInfo.GetProperty("canSubmit").GetBoolean() && !scopedInfo.GetProperty("isServerHost").GetBoolean()
            && scopedTag == Bind(namedLink, await Caps(namedLink)) && scopedTag == Bind(globalV6, await Caps(globalV6))
            && scopedTag == Bind(alternateLink, await Caps(alternateLink)),
            "Cookie retains one station across active interfaces, UTF-8 adapter names and routed IPv6");
        var secondAdapter = links[1];
        links[1] = secondAdapter with { Name = "17" };
        Check(!(await Caps(scoped)).GetProperty("authorized").GetBoolean(),
            "A numeric adapter name cannot shadow a different interface index");
        links[1] = secondAdapter with { Name = "Класс 1" };
        Check(!(await Caps(namedLink)).GetProperty("authorized").GetBoolean(),
            "An ambiguous interface name grants no workstation");
        links[1] = secondAdapter;
        foreach (var invalidLink in new[] { "fe80::a", "fe80::a%0", "fe80::a%7",
            "fe80::a%unknown", "fe80::a%17%19", "fe80::a%17,fe80::a%19", "2001:db8::a%17", "192.0.2.1%17" })
        {
            using var unknownLink = Station(invalidLink);
            unknownLink.DefaultRequestHeaders.Add("Cookie", primary.Cookie);
            var unavailable = await Caps(unknownLink);
            Check(!unavailable.GetProperty("authorized").GetBoolean() && !unavailable.GetProperty("canSubmit").GetBoolean()
                && unavailable.GetProperty("station").ValueKind == JsonValueKind.Null,
                "An unverified link cannot claim a station even with a cookie: " + invalidLink);
            await Rejected(unknownLink.GetAsync("/api/jobs"), "No job history for an unverified link");
        }
        using var loopback = Station("127.0.0.1", hostname: "localhost");
        if (automatic)
        {
            var stations = new object[] { new { name = "PC03", local = true }, new { name = "PC02" } };
            JobWorkspace.WriteJson(file, new { schemaVersion = 1, rooms = new[] { new { room = "A101", stations } } });
            using var v6 = Station("::1", hostname: "localhost");
            using var named = Station("192.0.2.4");
            using var remote = Station("192.0.2.2");
            remote.DefaultRequestHeaders.Add("Cookie", other.DefaultRequestHeaders.GetValues("Cookie").Single());
            named.DefaultRequestHeaders.Add("Cookie", primary.Cookie);
            Check(!(await Caps(pc)).GetProperty("authorized").GetBoolean(),
                "Removing a seat from the live table suspends its registered profile");
            var list = await admin.GetFromJsonAsync<JsonElement>("/api/registration/list");
            Check(list.GetProperty("stations").EnumerateArray().Single().GetProperty("name").GetString() == "PC02",
                "Only remote seats are offered for approval, including seats without DNS or IP");
            var localInfo = await Caps(loopback);
            var namedInfo = await Caps(named);
            var remoteInfo = await Caps(remote);
            Check(localInfo.GetProperty("isServerHost").GetBoolean() && namedInfo.GetProperty("isServerHost").GetBoolean()
                && !remoteInfo.GetProperty("isServerHost").GetBoolean(), "Only original server peers are queue-only");
            var tag = Bind(loopback, localInfo);
            using var localLink = Station("fe80::4%17");
            var linkInfo = await Caps(localLink);
            Check(linkInfo.GetProperty("isServerHost").GetBoolean() && Bind(localLink, linkInfo) == tag,
                "Server accessed by its scoped address keeps the local workstation and queue-only mode");
            Check(tag == Bind(v6, await Caps(v6)) && tag == Bind(named, namedInfo) &&
                tag != Bind(remote, remoteInfo), "Server name and localhost identify one local station");
            foreach (var peer in new[] { null, "bad", "192.0.2.2", "192.0.2.4", "127.0.0.1,192.0.2.2", "127.0.0.2" })
            {
                using var spoof = Station(peer, hostname: "localhost");
                await Rejected(spoof.GetAsync("/api/capabilities"), "Localhost requires a loopback proxy peer");
            }
            using var wrongPort = Station("::1", hostname: "localhost:8443");
            await Rejected(wrongPort.GetAsync("/api/capabilities"), "Localhost requires the HTTPS port");
            loopback.DefaultRequestHeaders.Add("Origin", "https://" + site);
            await Rejected(loopback.PostAsync("/api/jobs", Upload()), "Named origin cannot submit on localhost");
            loopback.DefaultRequestHeaders.Remove("Origin");
            loopback.DefaultRequestHeaders.Add("Origin", "https://localhost");
            var studentJob = await Submit(remote);
            var job = await Submit(loopback, modelica: true);
            Check(stationQueue.QueuePosition(studentJob) is int position && stationQueue.QueuePosition(job) == position + 1,
                "Server submission joins the same FIFO after a classroom submission");
            Check((await named.GetFromJsonAsync<JsonElement>("/api/jobs")).EnumerateArray()
                .Any(item => item.GetProperty("id").GetString() == job &&
                    item.GetProperty("calculationType").GetString() == "modelica"),
                "Localhost OM submission is visible on the named site for the same workstation");

            Lesson("L03");
            var legacy = await Caps(loopback);
            Check(legacy.GetProperty("isServerHost").GetBoolean() && legacy.GetProperty("canSubmit").GetBoolean() &&
                legacy.GetProperty("station").GetProperty("name").GetString() == "SERVER" &&
                legacy.GetProperty("station").GetProperty("lesson").GetString() == "L03",
                "Client-only tables admit the server to the current lesson");
            Check((await loopback.PostAsync("/api/jobs", Upload())).StatusCode == HttpStatusCode.Conflict,
                "Old local tab cannot submit under an implicit server identity");
            var implicitTag = Bind(loopback, legacy);
            Check(implicitTag != tag && implicitTag == Bind(named, await Caps(named)) &&
                implicitTag != Bind(remote, await Caps(remote)), "Implicit server has its own context on both URLs");
            var queued = await Submit(loopback);
            Check((await named.GetFromJsonAsync<JsonElement>("/api/jobs"))[0].GetProperty("id").GetString() == queued &&
                (await remote.GetFromJsonAsync<JsonElement>("/api/jobs")).GetArrayLength() == 0,
                "Server and students keep private lists in an implicit lesson");

            File.WriteAllText(file, File.ReadAllText(file).Replace("192.0.2.2", "192.0.2.4"));
            var conflict = await Caps(named);
            Check(conflict.GetProperty("isServerHost").GetBoolean() && conflict.GetProperty("authorized").GetBoolean()
                && Bind(named, conflict) == implicitTag,
                "A legacy IP label and a classroom cookie cannot change the local server identity");
            File.WriteAllText(file, "{}");
            var broken = await Caps(loopback);
            Check(broken.GetProperty("isServerHost").GetBoolean() && !broken.GetProperty("authorized").GetBoolean()
                && (await Caps(named)).GetProperty("isServerHost").GetBoolean()
                && !(await Caps(remote)).GetProperty("isServerHost").GetBoolean(),
                "Host detection is independent of workstation table validity");
            await Rejected(loopback.PostAsync("/api/jobs", Upload()), "Invalid live table blocks server submission");
            await api.StopAsync();
            return;
        }
        await Rejected(loopback.GetAsync("/api/capabilities"), "External classroom HTTPS has no localhost alias");
        foreach (var address in new[] { null, "bad", "192.0.2.3", "192.0.2.1,192.0.2.2" })
        {
            using var unknown = Station(address);
            var unbound = await Caps(unknown);
            Check(!unbound.GetProperty("authorized").GetBoolean() && unbound.GetProperty("isServerHost").ValueKind != JsonValueKind.True &&
                unbound.GetProperty("station").ValueKind == JsonValueKind.Null &&
                unbound.GetProperty("accessMode").GetString() == "workstation",
                "Unrecognized peers have public capabilities only");
            await Rejected(unknown.GetAsync("/api/jobs"), "No job list without a matched workstation");
        }

        var info = await Caps(pc);
        var seat = info.GetProperty("station");
        Check(info.GetProperty("canSubmit").GetBoolean() && seat.GetProperty("name").GetString() == "PC01" &&
              seat.GetProperty("room").GetString() == "A101" && seat.GetProperty("lesson").GetString() == "L01" &&
              !seat.TryGetProperty("group", out _) && !seat.TryGetProperty("details", out _),
              "Approved station recognized without exposing administrator notes");
        Check((await pc.PostAsync("/api/jobs", Upload())).StatusCode == HttpStatusCode.Conflict,
            "An unbound client cannot submit for a workstation");
        var original = Bind(pc, info);
        Check(original.Length == 64 && original != Bind(other, await Caps(other)), "Distinct approved profiles for different workstations");
        var attempt = Guid.NewGuid().ToString();
        var id = await Submit(pc, attempt);
        Check(await Submit(pc, attempt) == id, "Safe retry in the same lesson");
        Check(original == scopedTag && await Submit(scoped, attempt) == id &&
            (await namedLink.GetFromJsonAsync<JsonElement>("/api/jobs")).EnumerateArray()
                .Count(job => job.GetProperty("id").GetString() == id) == 1,
            "IPv4 submission and IPv6 retry share the same context, job and history");
        Check((await other.GetFromJsonAsync<JsonElement>("/api/jobs")).GetArrayLength() == 0,
              "Another workstation in the same lesson cannot list the job");
        var active = stationQueue.ClaimNext("2.01.06")!;
        Check(active.Id == id && active.GroupCode == "R-A101", "Workstation shares the existing queue");
        var snapshot = Path.Combine(stationWorkspace.DirectoryFor(active), "station.json");
        Lesson("l01", "Изменено");
        Check(Bind(pc, await Caps(pc)) == original, "Display case and group labels do not change ownership");
        // Finish a running task after the next class takes over.
        Lesson("L02");
        var next = await Caps(pc);
        Check((await scoped.GetAsync("/api/jobs")).StatusCode == HttpStatusCode.Conflict,
            "IPv6 tabs must reopen the list when the lesson changes");
        Check(next.GetProperty("station").GetProperty("lesson").GetString() == "L02", "Reload without restart");
        using var stale = await pc.GetAsync("/api/jobs");
        Check(stale.StatusCode == HttpStatusCode.Conflict &&
              (await stale.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("code").GetString() == "context_changed" &&
              (await pc.PostAsync("/api/jobs", Upload())).StatusCode == HttpStatusCode.Conflict,
              "Old tab cannot list or submit for the next class");
        await JobCompletion.CompleteAsync(stationQueue, stationWorkspace, active, 1, false, "Test");
        var captured = JsonSerializer.Deserialize<StationInfo>(File.ReadAllText(snapshot), JobWorkspace.Json);
        Check(captured is { Group: "Студенты", Lesson: "L01", Name: "PC01", Details: "Пример" },
              "Original station and lesson metadata survive completion");
        Check(Bind(pc, next) != original, "New lesson has a new scope");
        Check((await other.GetAsync("/api/jobs")).StatusCode == HttpStatusCode.Conflict,
              "Lesson change invalidates every station in the room");
        Bind(other, await Caps(other));
        foreach (var client in new[] { pc, other })
        {
            Check((await client.GetFromJsonAsync<JsonElement>("/api/jobs")).GetArrayLength() == 0 &&
                  (await Caps(client)).GetProperty("readyCount").GetInt32() == 0, "Private job list and ready count");
            await Rejected(client.GetAsync($"/api/jobs/{id}/manifest"), "Private manifest");
            await Rejected(client.GetAsync($"/api/jobs/{id}/files/0"), "Private file");
            await Rejected(client.PostAsync($"/api/jobs/{id}/receipt", null), "Private receipt");
        }
        Check(await Submit(pc, attempt) != id, "Same client ID in a new lesson is independent");
        Lesson("L01");
        Check(Bind(pc, await Caps(pc)) == original, "Admin can resume a lesson");
        var delivery = await pc.GetStringAsync($"/api/jobs/{id}/manifest");
        Check(!delivery.Contains("station.json") && !delivery.Contains("Студенты"),
              "Station metadata remains outside delivery");
        Check((await pc.PostAsync($"/api/jobs/{id}/receipt", null)).IsSuccessStatusCode,
              "Original station can confirm receipt");
        using var edge = Station("192.0.2.1");
        edge.DefaultRequestHeaders.UserAgent.ParseAdd("Chrome/130.0 Edg/130.0");
        var secondary = await enrollment.Enroll(edge, "PC01");
        var profiles = await admin.GetFromJsonAsync<JsonElement>("/api/registration/list");
        Check(profiles.GetProperty("registrations").EnumerateArray()
            .Single(p => p.GetProperty("id").GetString() == secondary.Id).GetProperty("browser").GetString() == "Microsoft Edge",
            "The administrator can distinguish Edge and Chrome on the same station");
        Check(primary.Id != secondary.Id && Bind(edge, await Caps(edge)) == original &&
            await edge.GetStringAsync($"/api/jobs/{id}/manifest") == delivery,
            "Two independently approved profiles share the station's delivered results");
        await enrollment.Revoke(primary.Id);
        Check((await Caps(pc)).GetProperty("registrationState").GetString() == "revoked" &&
            (await pc.GetAsync("/api/jobs")).StatusCode == HttpStatusCode.Forbidden &&
            (await scoped.PostAsync("/api/jobs", Upload())).StatusCode == HttpStatusCode.Forbidden &&
            (await globalV6.GetAsync($"/api/jobs/{id}/manifest")).StatusCode == HttpStatusCode.Forbidden &&
            (await namedLink.GetAsync($"/api/jobs/{id}/files/0")).StatusCode == HttpStatusCode.Forbidden &&
            (await pc.PostAsync($"/api/jobs/{id}/receipt", null)).StatusCode == HttpStatusCode.Forbidden,
            "Revocation blocks subsequent operations in every tab, including delivery and receipts");
        Check(await edge.GetStringAsync($"/api/jobs/{id}/manifest") == delivery,
            "Revocation is per profile and does not erase the station history");
        var replacement = await enrollment.Enroll(pc, "PC01");
        Check(replacement.Id != primary.Id && replacement.Cookie != primary.Cookie &&
            (await scoped.GetAsync("/api/jobs")).StatusCode == HttpStatusCode.Forbidden,
            "A new registration cannot resurrect a revoked cookie");
        File.Delete(keyFile);
        Check((await admin.GetAsync("/api/registration/list")).StatusCode == HttpStatusCode.Forbidden &&
            (await Caps(pc)).GetProperty("authorized").GetBoolean(),
            "A missing administration key blocks management without breaking registered workstations");
        File.WriteAllText(file, "{}");
        Check(!(await Caps(pc)).GetProperty("authorized").GetBoolean() &&
              (await pc.GetAsync("/api/jobs")).StatusCode == HttpStatusCode.Forbidden,
              "Invalid live table closes access instead of reverting to domain mode");
        await api.StopAsync();
    }

    async Task VerifyMonitor(JobRepository queue, JobWorkspace folders, HttpClient local, HttpClient admin,
        HttpClient student, string key, (TaskCompletionSource Started, TaskCompletionSource Resume) transfer)
    {
        const string endpoint = "/api/jobs/monitor";
        static async Task<HttpResponseMessage> Delete(HttpClient client, string[] ids, string? origin = null)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, endpoint + "/delete")
                { Content = JsonContent.Create(new { ids }) };
            request.Headers.Add("Origin", origin ?? "https://" + client.DefaultRequestHeaders.Host);
            return await client.SendAsync(request);
        }
        static async Task<JsonElement> Read(HttpClient client, string url) =>
            await client.GetFromJsonAsync<JsonElement>(url);
        static IEnumerable<string> Ids(JsonElement response, string group) =>
            response.GetProperty(group).EnumerateArray().Select(value => value.GetString()!);

        var remoteId = await Submit(student);
        var localId = await Submit(local);
        var current = queue.ClaimNext("2.01.10")!;
        var directory = folders.DirectoryFor(current);
        var log = $"{endpoint}/{remoteId}/log";
        var iterations = $"{endpoint}/{remoteId}/iterations";
        var path = Path.Combine(directory, "calculation.log");
        Check(current.Id == remoteId &&
            (await Read(local, "/api/jobs")).EnumerateArray().Single().GetProperty("id").GetString() == localId &&
            (await Read(student, "/api/jobs")).EnumerateArray().Single().GetProperty("id").GetString() == remoteId,
            "The local server and the student keep independent personal lists without a key");

        async Task Denied(HttpClient client, string description)
        {
            using var list = await client.GetAsync(endpoint);
            using var output = await client.GetAsync(log);
            using var progress = await client.GetAsync(iterations);
            using var remove = await Delete(client, [remoteId]);
            Check(list.StatusCode == HttpStatusCode.Forbidden && output.StatusCode == HttpStatusCode.Forbidden &&
                progress.StatusCode == HttpStatusCode.Forbidden && remove.StatusCode == HttpStatusCode.Forbidden, description);
        }
        await Denied(local, "The server role by itself grants no monitor, log, progress or deletion access");
        local.DefaultRequestHeaders.Add("X-Clark-Admin", Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
        await Denied(local, "An incorrect key is denied on the server");
        local.DefaultRequestHeaders.Remove("X-Clark-Admin");
        student.DefaultRequestHeaders.Add("X-Clark-Admin", key);
        await Denied(student, "The correct key cannot open the monitor from a registered remote PC");
        student.DefaultRequestHeaders.Remove("X-Clark-Admin");

        var page = await Read(admin, endpoint + "?limit=1&offset=0");
        var nextPage = await Read(admin, endpoint + "?limit=1&offset=1");
        var running = page.GetProperty("running");
        Check(page.GetProperty("hasNext").GetBoolean() && !nextPage.GetProperty("hasNext").GetBoolean() &&
            page.GetProperty("queuedCount").GetInt32() == 1 &&
            new[] { page, nextPage }.Select(item => item.GetProperty("jobs").EnumerateArray().Single()
                .GetProperty("id").GetString()).ToHashSet().SetEquals([remoteId, localId]) &&
            running.GetProperty("id").GetString() == remoteId && running.GetProperty("room").GetString() == "A101" &&
            running.GetProperty("station").GetString() == "PC01" && running.GetProperty("lesson").GetString() == "L01",
            $"Global paging on {admin.DefaultRequestHeaders.Host} keeps the running job visible across pages");
        await Rejected(admin.GetAsync(endpoint + "?limit=0"), "Invalid monitor page size");
        await Rejected(admin.GetAsync(endpoint + "?offset=-1"), "Negative monitor page offset");
        await Rejected(admin.GetAsync(log + "?offset=-1"), "Negative log offset");
        await Rejected(admin.GetAsync(iterations + "?offset=-1"), "Negative iteration protocol offset");
        await Rejected(admin.GetAsync($"{endpoint}/invalid/iterations"), "Invalid job ID for the iteration protocol");

        // Model the worker's inherited write handle. Notifications must not consume
        // the first byte of a UTF-8 character split across two solver writes.
        using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
        {
            var prefix = Encoding.UTF8.GetBytes("Шаг 1\n");
            var suffix = Encoding.UTF8.GetBytes("Невязка 0,1\n");
            stream.Write(prefix);
            stream.WriteByte(suffix[0]);
            stream.Flush();
            var start = await Read(admin, log + "?offset=0");
            Check(start.GetProperty("text").GetString() == "Шаг 1\n" &&
                start.GetProperty("next").GetInt64() == prefix.Length, "Incomplete UTF-8 suffix stays in the live log");
            stream.Write(suffix, 1, suffix.Length - 1);
            stream.Flush();
            var delta = await Read(admin, log + "?offset=" + prefix.Length);
            Check(delta.GetProperty("text").GetString() == "Невязка 0,1\n" &&
                delta.GetProperty("next").GetInt64() == stream.Length && !delta.GetProperty("more").GetBoolean(),
                "Only new complete characters are delivered while the solver still owns the file");

            // CMD diagnostics and UTF-8 output share the same service handle on Windows.
            const string diagnostic = "\"chcp\" не является внутренней или внешней\r\n" +
                "командой, исполняемой программой или пакетным файлом.\r\n";
            const string launcher = "Решатель REAL32: \"D:\\clark.app\\runtime\\bin\\clark3XX32.exe\"\r\n";
            var oem = CodePagesEncodingProvider.Instance.GetEncoding(866)!.GetBytes(diagnostic);
            var utf8 = Encoding.UTF8.GetBytes(launcher);
            var mixedStart = stream.Position;
            stream.Write(oem);
            stream.WriteByte(utf8[0]);
            stream.Flush();
            var beforeSplit = await Read(admin, log + "?offset=" + mixedStart);
            var resume = beforeSplit.GetProperty("next").GetInt64();
            Check(beforeSplit.GetProperty("text").GetString() == diagnostic && resume == mixedStart + oem.Length,
                "An OEM error does not consume an incomplete UTF-8 character on the next line");
            stream.Write(utf8, 1, utf8.Length - 1);
            stream.Flush();
            var complete = await Read(admin, log + "?offset=" + resume);
            Check(complete.GetProperty("text").GetString() == launcher &&
                complete.GetProperty("next").GetInt64() == stream.Length,
                "UTF-8 launcher output resumes at its original byte offset after the OEM diagnostic");
            var combined = await Read(admin, log + "?offset=" + mixedStart);
            Check(combined.GetProperty("text").GetString() == diagnostic + launcher &&
                combined.GetProperty("next").GetInt64() == stream.Length,
                "One read decodes the Windows chcp error and the Russian REAL32 launcher line independently");

            stream.Write(Encoding.UTF8.GetBytes(new string('x', 70000) + "Конец\n"));
            stream.Flush();
            var tail = await Read(admin, log);
            var text = tail.GetProperty("text").GetString()!;
            Check(tail.GetProperty("truncated").GetBoolean() &&
                text.EndsWith("Конец\n", StringComparison.Ordinal) && Encoding.UTF8.GetByteCount(text) <= 65536 &&
                tail.GetProperty("next").GetInt64() == stream.Length, "Initial console read is a bounded tail");
        }
        var waiting = await Read(admin, iterations);
        Check(waiting.GetProperty("text").GetString() == "" && waiting.GetProperty("next").GetInt64() == 0 &&
            !waiting.GetProperty("reset").GetBoolean() && !waiting.GetProperty("more").GetBoolean(),
            "The iteration monitor waits for output3XX without substituting the console log");
        var outputDir = Directory.CreateDirectory(Path.Combine(directory, "output3XX"));
        var protocol = Path.Combine(outputDir.FullName, "prot-iter.txt");
        if (OperatingSystem.IsLinux())
        {
            File.CreateSymbolicLink(protocol, path);
            await Rejected(admin.GetAsync(iterations), "A symbolic link cannot replace prot-iter.txt");
            File.Delete(protocol);
            var alternate = Path.Combine(directory, "other-output");
            Directory.Move(outputDir.FullName, alternate);
            File.WriteAllText(Path.Combine(alternate, "prot-iter.txt"), "Other output");
            Directory.CreateSymbolicLink(outputDir.FullName, alternate);
            await Rejected(admin.GetAsync(iterations), "A symbolic link cannot replace output3XX");
            Directory.Delete(outputDir.FullName);
            Directory.Move(alternate, outputDir.FullName);
            File.Delete(protocol);
        }
        const string step = "idtk = 1 (20)\n";
        const string message = "Итерация 100\t0.001\n";
        using (var stream = new FileStream(protocol, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
        {
            var line = Encoding.UTF8.GetBytes(message);
            stream.Write(Encoding.UTF8.GetBytes(step));
            stream.WriteByte(line[0]);
            stream.Flush();
            var start = await Read(admin, iterations + "?offset=0");
            var position = start.GetProperty("next").GetInt64();
            Check(start.GetProperty("text").GetString() == step && position == Encoding.UTF8.GetByteCount(step),
                "The monitor displays a step before solver exit and holds a split UTF-8 character");
            stream.Write(line, 1, line.Length - 1);
            stream.Flush();
            var delta = await Read(admin, iterations + "?offset=" + position);
            Check(delta.GetProperty("text").GetString() == message &&
                delta.GetProperty("next").GetInt64() == stream.Length && !delta.GetProperty("more").GetBoolean(),
                "The next poll returns only the new UTF-8 solver output, counted in bytes");
        }
        var longProtocol = new string('x', 65535) + "Шаг\n";
        File.WriteAllText(protocol, longProtocol);
        var chunk = await Read(admin, iterations + "?offset=0");
        var next = chunk.GetProperty("next").GetInt64();
        var remainder = await Read(admin, iterations + "?offset=" + next);
        var last = await Read(admin, iterations);
        Check(chunk.GetProperty("more").GetBoolean() && next == 65535 &&
            chunk.GetProperty("text").GetString() + remainder.GetProperty("text").GetString() == longProtocol &&
            last.GetProperty("truncated").GetBoolean() && last.GetProperty("text").GetString()!.Length <= 65536,
            "The protocol tail is bounded and chunked reads preserve UTF-8 across the 64 KiB boundary");
        File.WriteAllText(protocol, step);
        var reset = await Read(admin, iterations + "?offset=" + next);
        Check(reset.GetProperty("reset").GetBoolean() && reset.GetProperty("text").GetString() == step &&
            reset.GetProperty("next").GetInt64() == Encoding.UTF8.GetByteCount(step),
            "The monitor resets a stale byte cursor when the solver truncates its protocol");
        File.AppendAllText(protocol, message);
        File.WriteAllText(Path.Combine(outputDir.FullName, "_summary_out.txt"), "OK");
        await JobCompletion.CompleteAsync(queue, folders, current, 0, false, "OK");
        var oldManifest = $"/api/jobs/{remoteId}/manifest";
        Check((await student.GetAsync(oldManifest)).IsSuccessStatusCode &&
            (await Read(admin, log)).GetProperty("text").GetString()!.EndsWith("Конец\n", StringComparison.Ordinal),
            "A completed result can be received and the monitor can finish reading its log");
        Check((await Read(admin, iterations)).GetProperty("text").GetString() == step + message,
            "The completed job retains its final iteration protocol alongside the console log");
        using (var file = new HttpRequestMessage(HttpMethod.Get, $"/api/jobs/{remoteId}/files/0"))
        {
            file.Headers.Add("X-Test-Hold-File", "1");
            var download = student.SendAsync(file);
            try
            {
                await transfer.Started.Task.WaitAsync(TimeSpan.FromSeconds(10));
                using var denied = await Delete(admin, [remoteId]);
                var busy = await denied.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
                Check(!Ids(busy, "deleted").Any() && Ids(busy, "failed").SequenceEqual([remoteId]) &&
                    Directory.Exists(directory) && queue.Get(current.Owner, remoteId) != null,
                    "Deletion skips a job during active file delivery");
            }
            finally { transfer.Resume.TrySetResult(); }
            using var delivered = await download;
            Check(delivered.IsSuccessStatusCode && (await delivered.Content.ReadAsByteArrayAsync()).Length > 0,
                "The pending transfer completes after the deletion attempt");
        }
        var failed = queue.ClaimNext("2.01.10")!;
        var pendingId = await Submit(student);
        var failedDir = folders.DirectoryFor(failed);
        File.WriteAllBytes(Path.Combine(failedDir, "calculation.log"), [0x8e, 0xe8, 0xa8, 0xa1, 0xaa, 0xa0]);
        Check((await Read(admin, $"{endpoint}/{localId}/log")).GetProperty("text").GetString() == "Ошибка",
            "OEM 866 Windows PowerShell diagnostics remain readable");
        Check((await Delete(admin, [remoteId], "https://other.example")).StatusCode == HttpStatusCode.Forbidden &&
            (await Delete(admin, [remoteId, remoteId])).StatusCode == HttpStatusCode.BadRequest &&
            (await Delete(admin, [remoteId, "../other"])).StatusCode == HttpStatusCode.BadRequest &&
            Directory.Exists(directory), "Foreign origin, duplicates or invalid IDs cannot start a deletion");
        if (OperatingSystem.IsLinux())
        {
            var outside = Path.Combine(root.FullName, "outside-jobs");
            Directory.Move(directory, outside);
            Directory.CreateSymbolicLink(directory, outside);
            using var linked = await admin.GetAsync(log);
            using var refused = await Delete(admin, [remoteId]);
            Check(!linked.IsSuccessStatusCode && Ids(await refused.Content.ReadFromJsonAsync<JsonElement>(), "failed")
                .SequenceEqual([remoteId]) && File.Exists(Path.Combine(outside, "calculation.log")),
                "A substituted job directory grants neither log access nor deletion outside the queue");
            Directory.Delete(directory);
            Directory.Move(outside, directory);
        }
        var missing = Guid.NewGuid().ToString("N");
        using var mixed = await Delete(admin, [remoteId, localId, pendingId, missing]);
        var result = await mixed.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Check(Ids(result, "deleted").SequenceEqual([remoteId]) &&
            Ids(result, "failed").ToHashSet().SetEquals([localId, pendingId, missing]) &&
            !Directory.Exists(directory) && queue.Get(current.Owner, remoteId) == null &&
            (await student.GetAsync(oldManifest)).StatusCode == HttpStatusCode.NotFound &&
            (await admin.GetAsync(iterations)).StatusCode == HttpStatusCode.NotFound &&
            queue.Running().Single().Id == localId && Directory.Exists(failedDir) && queue.QueuePosition(pendingId) == 1,
            "Only the selected finished job disappears from disk, history and delivery. Active jobs survive");
        await JobCompletion.CompleteAsync(queue, folders, failed, 1, false, "Failed");
        var stopped = queue.ClaimNext("2.01.10")!;
        await JobCompletion.CompleteAsync(queue, folders, stopped, null, true, "Stopped");
        using var finished = await Delete(admin, [localId, pendingId]);
        var cleared = await finished.EnsureSuccessStatusCode().Content.ReadFromJsonAsync<JsonElement>();
        Check(Ids(cleared, "deleted").ToHashSet().SetEquals([localId, pendingId]) && !Ids(cleared, "failed").Any() &&
            !Directory.Exists(failedDir) && !Directory.Exists(folders.DirectoryFor(stopped)) &&
            (await Read(admin, endpoint)).GetProperty("jobs").GetArrayLength() == 0 &&
            (await Read(student, "/api/capabilities")).GetProperty("readyCount").GetInt32() == 0,
            "Deleting failed and interrupted jobs together also clears outstanding collection counts");
    }

    async Task Rejected(Task<HttpResponseMessage> request, string title)
    {
        using var response = await request;
        Check((int)response.StatusCode is >= 400 and < 500, $"{title} (HTTP {(int)response.StatusCode})");
    }

    async Task<string> Submit(HttpClient client, string? key = null, bool modelica = false)
    {
        using var response = await client.PostAsync(modelica ? "/api/jobs/modelica" : "/api/jobs",
            Upload(key, calculationType: modelica ? "modelica" : null));
        if (response.StatusCode is not (HttpStatusCode.Created or HttpStatusCode.OK))
            throw new InvalidOperationException($"Submission rejected: {response.StatusCode} {await response.Content.ReadAsStringAsync()}");
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }

    async Task VerifyDownload(HttpClient client, string id, string status)
    {
        var manifest = await client.GetFromJsonAsync<JsonElement>($"/api/jobs/{id}/manifest");
        Check(manifest.GetProperty("id").GetString() == id && manifest.GetProperty("status").GetString() == status,
            $"Result identity and status for {status}");
        var files = new Dictionary<string, byte[]>();
        int index = 0;
        foreach (var entry in manifest.GetProperty("files").EnumerateArray())
        {
            var bytes = await client.GetByteArrayAsync($"/api/jobs/{id}/files/{index++}");
            if (bytes.LongLength != entry.GetProperty("size").GetInt64() ||
                !string.Equals(Hash(bytes), entry.GetProperty("sha256").GetString(), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Received result does not match the manifest.");
            files.Add(entry.GetProperty("path").GetString()!, bytes);
        }
        Check(files.ContainsKey("input3XX/general.txt") && files.ContainsKey("input3XX/xapLibFMM/сталь.txt") &&
              (status == "FAILED" || files.ContainsKey("output3XX/field.h5")), $"Verified inputs and available files for {status}");
        string report = Encoding.UTF8.GetString(files["output3XX/_summary_out.txt"]);
        Check(report.Contains("STATUS = " + status, StringComparison.Ordinal), $"Report distinguishes {status}");
    }
}
finally
{
    // The test owns this one temporary root. No installed CLARK data is touched.
    // Windows may still be releasing the child process's working directory
    // just after the Job Object reports exit. Surface persistent cleanup errors.
    for (int attempt = 0; ; attempt++)
    {
        try
        {
            root.Delete(recursive: true);
            break;
        }
        catch (IOException ex) when (OperatingSystem.IsWindows() &&
            (ex.HResult & 0xffff) is 32 or 145 && attempt < 20)
        {
            await Task.Delay(150);
        }
    }
}
Console.WriteLine($"JobServer integration checks: {checks} passed.");

async Task VerifyWindowsRunner(SolverDiscovery solver)
{
    var jobs = new JobWorkspace(Path.Combine(root.FullName, "Windows runner"));
    jobs.Initialize();
    var runner = new SolverRunner(solver, jobs);
    JobRecord Prepare()
    {
        var job = jobs.NewJob(new JobOwner("anna", "G001"), Guid.NewGuid().ToString(), "Test");
        jobs.Create(job);
        Directory.CreateDirectory(Path.Combine(jobs.DirectoryFor(job), "input3XX"));
        return job;
    }

    // Replace only the test installation's launcher. No MPI or installed CLARK is involved.
    File.WriteAllText(solver.Launcher, """
        param([string] $TaskListPath)
        $ErrorActionPreference = 'Stop'
        if ((Get-ExecutionPolicy -Scope Process) -ne 'RemoteSigned') { throw 'Incorrect solver process policy' }
        $directory = [IO.Path]::GetDirectoryName($TaskListPath)
        $tasks = [IO.File]::ReadAllLines($TaskListPath)
        if ($tasks.Length -ne 1 -or $tasks[0] -cne $directory) { throw 'Unexpected task list' }
        if ($env:CLARK_NO_PAUSE -ne '1') { throw 'Missing unattended mode' }
        [Console]::WriteLine("run=$env:CLARK_RESULT_RUN_ID")
        if (![IO.File]::Exists((Join-Path $directory 'wait'))) { exit 17 }
        $start = [Diagnostics.ProcessStartInfo]::new()
        $start.FileName = Join-Path $PSHOME 'powershell.exe'
        $start.Arguments = '-NoLogo -NoProfile -NonInteractive -Command "Start-Sleep -Seconds 60"'
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $child = [Diagnostics.Process]::Start($start)
        $pidFile = Join-Path $directory 'child.pid'
        [IO.File]::WriteAllText("$pidFile.tmp", [string] $child.Id)
        [IO.File]::Move("$pidFile.tmp", $pidFile)
        $child.WaitForExit()
        """);

    // The parent must not enable scripts for the runner. Exercise both launchers
    // and the installer check with a restrictive inherited process preference.
    const string policy = "PSExecutionPolicyPreference";
    var original = Environment.GetEnvironmentVariable(policy);
    var modulePath = Environment.GetEnvironmentVariable("PSModulePath");
    try
    {
        Environment.SetEnvironmentVariable(policy, "Restricted");
        var foreignModules = Directory.CreateDirectory(Path.Combine(root.FullName, "foreign modules")).FullName;
        Environment.SetEnvironmentVariable("PSModulePath", foreignModules);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var probe = Path.Combine(root.FullName, "Test-ClarkPowerShell.ps1");
        var probeLog = Path.Combine(jobs.Root, "worker-powershell.log");
        File.WriteAllText(probe, """
            param([string] $LauncherPath)
            $ErrorActionPreference = 'Stop'
            if ($env:CLARK_RESULT_RUN_ID -or !(Test-Path -LiteralPath $LauncherPath -PathType Leaf)) { exit 2 }
            if ((Get-ExecutionPolicy -Scope Process) -ne 'RemoteSigned') { exit 3 }
            """);
        Check(runner.CheckPowerShell(probe, timeout.Token) == 0 &&
              File.ReadAllLines(probeLog).Last() == $"CLARK {Environment.ProcessId} 0" &&
              !Directory.EnumerateDirectories(jobs.Root).Any(), "Worker PowerShell check succeeds without creating a job");
        File.WriteAllText(probe, "exit 4");
        Check(runner.CheckPowerShell(probe, timeout.Token) == 4 &&
              File.ReadAllLines(probeLog).Last() == $"CLARK {Environment.ProcessId} 4",
              "Worker check replaces stale success with the latest failure");

        var job = Prepare();
        int code = await runner.RunAsync(job, timeout.Token);
        var log = File.ReadAllText(Path.Combine(jobs.DirectoryFor(job), "calculation.log"));
        if (code != 17) throw new InvalidOperationException($"PowerShell exited with {code}. {log.Trim()}");
        Check(log.Contains($"run={job.Id}", StringComparison.Ordinal),
            "Windows PowerShell receives the task list and run ID, redirects output and returns its exit code");

        File.WriteAllText(solver.OmLauncher, """
            [CmdletBinding()]
            param([string] $TaskListPath)
            $ErrorActionPreference = 'Stop'
            if ((Get-ExecutionPolicy -Scope Process) -ne 'RemoteSigned') { throw 'Incorrect OM process policy' }
            $tasks = [IO.File]::ReadAllLines($TaskListPath)
            if ($tasks.Length -ne 1 -or $tasks[0] -cne [IO.Path]::GetDirectoryName($TaskListPath)) { exit 2 }
            if (![IO.File]::Exists((Join-Path $tasks[0] 'input3XX\om-client.json'))) { exit 3 }
            [Console]::WriteLine("modelica=$env:CLARK_RESULT_RUN_ID")
            exit 0
            """);
        var coupled = Prepare() with { CalculationType = "modelica" };
        var omDirectory = jobs.DirectoryFor(coupled);
        var input = Path.Combine(omDirectory, "input3XX");
        File.WriteAllText(Path.Combine(input, "om-client.json"),
            """{"schema":"clark-om-client/1","model":"circuit","dataFile":"data.json","couplingFile":"exchange.json"}""");
        File.WriteAllText(Path.Combine(input, "general.txt"), "{\"doubleFloat\":true}\r\nsecond line");
        foreach (var name in new[] { "data.json", "exchange.json", "conrab.txt" })
            File.WriteAllText(Path.Combine(input, name), "{}");
        int omCode = await runner.RunAsync(coupled, timeout.Token);
        var omLog = File.ReadAllText(Path.Combine(omDirectory, "calculation.log"));
        Check(omCode == 0 && omLog.Contains($"modelica={coupled.Id}", StringComparison.Ordinal),
            "OM jobs invoke only the dedicated noninteractive launcher with exactly one task");
        Check(Environment.GetEnvironmentVariable(policy) == "Restricted" &&
              Environment.GetEnvironmentVariable("PSModulePath") == foreignModules,
            "The parent execution policy and module path are unchanged by the probe, solver and OM jobs");

        var interrupt = Prepare();
        string directory = jobs.DirectoryFor(interrupt);
        File.WriteAllText(Path.Combine(directory, "wait"), "");
        var marker = Path.Combine(directory, "child.pid");
        using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var pending = runner.RunAsync(interrupt, stop.Token);
        Process child;
        try
        {
            while (!File.Exists(marker) && !pending.IsCompleted) await Task.Delay(50);
            if (pending.IsCompleted)
                throw new InvalidOperationException("PowerShell exited before cancellation.");
            child = Process.GetProcessById(int.Parse(File.ReadAllText(marker)));
            Check(!child.HasExited && !stop.IsCancellationRequested, "PowerShell child is running before cancellation");
        }
        finally
        {
            await stop.CancelAsync();
            try { await pending; }
            catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        }
        using (child)
        {
            await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
            Check(pending.IsCanceled && child.HasExited, "Cancelling the Win32 Job Object also stops the PowerShell child");
        }
    }
    finally
    {
        Environment.SetEnvironmentVariable("PSModulePath", modulePath);
        Environment.SetEnvironmentVariable(policy, original);
    }
}

static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));

static MultipartFormDataContent Upload(string? clientId = null, bool badHash = false, string? extra = null,
    string? calculationType = null, bool? om = null, bool real64 = true)
{
    var input = new Dictionary<string, byte[]> {
        ["input3XX/general.txt"] = "{}"u8.ToArray(),
        ["input3XX/conrab.txt"] = "{}"u8.ToArray(),
        ["input3XX/xapLibFMM/сталь.txt"] = "material"u8.ToArray()
    };
    if (om ?? calculationType == "modelica")
    {
        input["input3XX/general.txt"] = JsonSerializer.SerializeToUtf8Bytes(new { doubleFloat = real64 });
        input["input3XX/om-client.json"] =
            """{"schema":"clark-om-client/1","model":"circuit","dataFile":"data.json","couplingFile":"server-config.json"}"""u8.ToArray();
        input["input3XX/data.json"] = "{}"u8.ToArray();
        input["input3XX/server-config.json"] = "{}"u8.ToArray();
    }
    if (extra != null) input[extra] = [1];
    var files = input.Select(item => new {
        path = item.Key, size = item.Value.Length, sha256 = badHash ? new string('0', 64) : Hash(item.Value)
    }).ToArray();
    var body = new MultipartFormDataContent();
    clientId ??= Guid.NewGuid().ToString();
    var manifest = calculationType == null
        ? JsonSerializer.Serialize(new { clientId, name = "Модель", files })
        : JsonSerializer.Serialize(new { clientId, name = "Модель", files, calculationType });
    body.Add(new StringContent(manifest, Encoding.UTF8), "manifest");
    int index = 0;
    foreach (var bytes in input.Values)
        body.Add(new ByteArrayContent(bytes), "files", $"file-{index++}");
    return body;
}

sealed class TestIdentity : IJobIdentity
{
    public JobOwner? Resolve(HttpContext context) => context.Request.Headers["X-Test-Owner"].ToString() switch
    {
        "anna" => new JobOwner("anna", "G001"),
        "boris" => new JobOwner("boris", "G002"),
        _ => null
    };
}


sealed class TestRunner(JobWorkspace workspace) : ISolverRunner
{
    public List<string> Started { get; } = [];

    public Task<int> RunAsync(JobRecord job, CancellationToken token)
    {
        Started.Add(job.Id);
        if (Started.Count == 1) throw new IOException("Simulated launch failure");
        var directory = Directory.CreateDirectory(Path.Combine(workspace.DirectoryFor(job), "output3XX"));
        File.WriteAllText(Path.Combine(directory.FullName, "_summary_out.txt"), "Задание: контроль\nФайлы результатов:\n");
        return Task.FromResult(0);
    }
}
