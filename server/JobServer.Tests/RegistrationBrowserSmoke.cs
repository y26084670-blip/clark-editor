using System.Diagnostics;
using System.Net;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

// Exercise the embedded UI with a real browser-generated Origin. The loopback
// fixture has one synthetic request and no connection to a workstation database.
internal static class RegistrationBrowserSmoke
{
    public static async Task Run(string page, Action<bool, string> check)
    {
        if (OperatingSystem.IsWindows() && Environment.GetEnvironmentVariable("GITHUB_ACTIONS") == "true")
        {
            await Verify(Installed(@"Google\Chrome\Application\chrome.exe"), page, check);
            await Verify(Installed(@"Microsoft\Edge\Application\msedge.exe"), page, check);
        }
        else if (Environment.GetEnvironmentVariable("CLARK_TEST_BROWSER") is { Length: > 0 } browser)
            await Verify(browser, page, check);
    }

    private static string Installed(string relative) =>
        new[] { Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.ProgramFilesX86 }
            .Select(folder => Path.Combine(Environment.GetFolderPath(folder), relative))
            .FirstOrDefault(File.Exists) ?? throw new FileNotFoundException(relative);

    private const string Driver = """
        <script>
        window.confirm = () => true;
        const observer = new MutationObserver(() => {
            const seat = document.querySelector('#pending select');
            if (!seat || seat.options.length < 2) return;
            observer.disconnect();
            seat.selectedIndex = 1;
            seat.dispatchEvent(new Event('change'));
            document.querySelector('#pending .primary').click();
        });
        observer.observe(document.getElementById('pending'), {childList:true, subtree:true});
        const status = document.querySelector('[aria-controls="status"]');
        const monitor = document.querySelector('[aria-controls="monitor"]');
        const navigation = new MutationObserver(() => {
            if (!document.getElementById('notice').hidden && !status.disabled) status.click();
            else if (document.getElementById('serverDetails').textContent.includes('AMD')) {
                navigation.disconnect();
                monitor.click();
            }
        });
        navigation.observe(document.getElementById('main'), {attributes:true, childList:true, subtree:true});
        const input = document.getElementById('keyFile');
        const files = new DataTransfer();
        files.items.add(new File(['A'.repeat(64)], 'workstation-admin.key'));
        input.files = files.files;
        input.dispatchEvent(new Event('change'));
        </script>
        """;

    private static async Task Verify(string executable, string page, Action<bool, string> check)
    {
        var host = WebApplication.CreateBuilder();
        host.WebHost.ConfigureKestrel(server => server.Listen(IPAddress.Loopback, 0));
        host.Logging.ClearProviders();
        await using var app = host.Build();
        var approved = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var monitored = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var context = new string('B', 64);
        static bool Authenticated(HttpRequest request) =>
            request.Headers["X-Clark-Request"] == "1" && request.Headers["X-Clark-Admin"] == new string('A', 64);
        app.MapGet("/api/monitor/status", (HttpRequest request) => Authenticated(request)
            ? Results.Json(new
            {
                serverName = "AMD", serverVersion = "1.9.0", monitorAvailable = true,
                station = new { room = "A101", name = "PC01", lesson = "L01", context }
            }) : Results.StatusCode(403));
        app.MapGet("/api/jobs/monitor", (HttpRequest request) =>
        {
            monitored.TrySetResult(Authenticated(request) && request.Headers["X-Clark-Context"] == context);
            return Results.Json(new { jobs = Array.Empty<object>(), queuedCount = 0, hasNext = false });
        });
        app.MapGet("/api/registration/admin", (HttpContext http) =>
        {
            http.Response.Headers["Referrer-Policy"] = "no-referrer";
            return Results.Content(page.Replace("</body>", Driver + "</body>"), "text/html; charset=utf-8");
        });
        app.MapGet("/api/registration/list", () => new
        {
            stations = new[] { new { room = "A101", name = "PC02", lesson = "L01" } },
            registrations = new[] { new { id = "TEST", state = "pending", browser = "Test",
                createdAt = DateTimeOffset.UtcNow, expiresAt = DateTimeOffset.UtcNow.AddMinutes(15) } }
        });
        app.MapPost("/api/registration/approve", (HttpRequest request) =>
        {
            approved.TrySetResult(request.Headers.Origin == app.Urls.Single() && Authenticated(request));
            return Results.NoContent();
        });
        await app.StartAsync();
        var profile = Directory.CreateTempSubdirectory("clark-registration-");
        var name = Path.GetFileName(executable);
        try
        {
            var start = new ProcessStartInfo(executable)
            {
                UseShellExecute = false,
                ArgumentList = { "--headless", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
                    "--user-data-dir=" + profile.FullName, app.Urls.Single() + "/api/registration/admin" }
            };
            using var browser = Process.Start(start)!;
            try
            {
                var done = await Task.WhenAny(approved.Task, browser.WaitForExitAsync(), Task.Delay(TimeSpan.FromSeconds(45)));
                check(done == approved.Task && await approved.Task, $"{name}: workstation approval preserves Origin");
                done = await Task.WhenAny(monitored.Task, browser.WaitForExitAsync(), Task.Delay(TimeSpan.FromSeconds(15)));
                check(done == monitored.Task && await monitored.Task, $"{name}: one key for registration, status and queue");
            }
            finally
            {
                if (!browser.HasExited) browser.Kill(entireProcessTree: true);
                await browser.WaitForExitAsync();
            }
        }
        finally
        {
            try { profile.Delete(true); } catch (IOException) { /* Windows may still hold a profile lock. */ }
        }
    }
}
