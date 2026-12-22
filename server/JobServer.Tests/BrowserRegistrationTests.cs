using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Clark.JobServer;

internal sealed class BrowserRegistrationTests(HttpClient admin, string key, Action<bool, string> check)
{
    private const string Api = "/api/registration";
    private const string Cookie = "__Host-ClarkStation=";

    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now { get; set; } = DateTimeOffset.UtcNow;
        public override DateTimeOffset GetUtcNow() => Now;
    }

    private static string Token() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32));

    public static void VerifyStore(string root, Action<bool, string> check)
    {
        var clock = new Clock();
        var path = Path.Combine(root, "browser store.sqlite");
        var store = new RegistrationStore(path, clock);
        const string address = "192.0.2.1";
        var token = Token();
        check(store.Find(null) == null && store.Find("invalid") == null, "Unknown cookies do not confer access");
        var pending = store.Request(token, "Chrome", address)!;
        check(store.Request(token, "Chrome", address) == pending && store.List().Count == 1,
            "Repeated registration requests do not create duplicate applications");
        var reopened = new RegistrationStore(path, clock);
        check(reopened.Find(token) == pending && !Encoding.ASCII.GetString(File.ReadAllBytes(path)).Contains(token),
            "Pending registrations survive a restart and no raw cookie is stored in SQLite");
        var other = Token();
        var stale = store.Request(other, "Edge", address)!;
        bool first = false, second = false;
        Parallel.Invoke(() => first = store.Approve(pending.Id, "A101", "PC01"),
            () => second = reopened.Approve(pending.Id, "A101", "PC02"));
        check(first != second && reopened.Find(token)?.Name == (first ? "PC01" : "PC02") &&
            !store.Revoke(pending.Id, "pending"), "Only one decision wins and a stale rejection cannot revoke it");
        clock.Now = stale.ExpiresAt;
        check(store.Find(other)?.State == "expired" && !store.Approve(stale.Id, "A101", "PC02") &&
            store.Request(other, "Edge", address) == null && reopened.List().Count == 1,
            "Expired requests cannot be approved or reused");
        clock.Now = pending.CreatedAt.AddDays(365);
        check(reopened.Find(token) is { State: "expired", Room: null, Name: null } && store.List().Count == 0,
            "Approved profiles expire and their seat information is no longer returned");
        for (var i = 0; i < 8; i++) _ = store.Request(Token(), "Chrome", address);
        check(store.Request(Token(), "Chrome", address) == null &&
            store.Request(Token(), "Chrome", "192.0.2.2") != null && store.List().Count == 9,
            "Pending requests are bounded independently for each source");
    }

    private static Task<HttpResponseMessage> Post(HttpClient client, string path, object? body = null,
        string? origin = null)
    {
        var message = new HttpRequestMessage(HttpMethod.Post, Api + "/" + path);
        if (body != null) message.Content = JsonContent.Create(body);
        message.Headers.Add("Origin", origin ?? "https://" + client.DefaultRequestHeaders.Host);
        return client.SendAsync(message);
    }

    private static async Task<JsonElement> Status(HttpClient client) =>
        await client.GetFromJsonAsync<JsonElement>(Api + "/status");

    private async Task<(string Id, string Cookie)> Request(HttpClient client)
    {
        using var response = await Post(client, "request", new { });
        response.EnsureSuccessStatusCode();
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        var id = json.GetProperty("id").GetString()!;
        string header = response.Headers.GetValues("Set-Cookie").Single();
        string cookie = header.Split(';')[0];
        string token = cookie[Cookie.Length..];
        var flags = header.Split(';', StringSplitOptions.TrimEntries).ToHashSet(StringComparer.OrdinalIgnoreCase);
        check(cookie.StartsWith(Cookie, StringComparison.Ordinal) && token.Length == 64 &&
            flags.Contains("Secure") && flags.Contains("HttpOnly") && flags.Contains("Path=/") &&
            flags.Contains("SameSite=Lax") && flags.Contains("Max-Age=31536000") &&
            !flags.Any(x => x.StartsWith("domain=", StringComparison.OrdinalIgnoreCase)) &&
            !json.GetRawText().Contains(token) && id != token && json.GetProperty("state").GetString() == "pending" &&
            response.Headers.CacheControl?.NoStore == true, "Persistent enrollment uses an opaque protected host cookie");
        client.DefaultRequestHeaders.Remove("Cookie");
        client.DefaultRequestHeaders.Add("Cookie", cookie);
        var caps = await client.GetFromJsonAsync<JsonElement>("/api/capabilities");
        check(caps.GetProperty("registrationState").GetString() == "pending" &&
            !caps.GetProperty("canSubmit").GetBoolean() &&
            (await client.GetAsync("/api/jobs")).StatusCode == HttpStatusCode.Forbidden,
            "Pending approval grants no job access");
        return (id, cookie);
    }

    public async Task VerifyAccess(HttpClient pc, HttpClient other)
    {
        var initial = await other.GetFromJsonAsync<JsonElement>("/api/capabilities");
        check(initial.GetProperty("registrationState").GetString() == "unregistered" &&
            !initial.GetProperty("authorized").GetBoolean() && !initial.GetProperty("canSubmit").GetBoolean(),
            "A matching legacy IP grants no access before registration");
        using var page = await pc.GetAsync(Api);
        var clientMarkup = await page.Content.ReadAsStringAsync();
        check(page.Content.Headers.ContentType?.MediaType == "text/html" &&
            !clientMarkup.Contains("X-Clark-Admin") && !clientMarkup.Contains("keyFile") &&
            page.Headers.CacheControl?.NoStore == true &&
            page.Headers.GetValues("Content-Security-Policy").Single().Contains("frame-ancestors 'none'") &&
            (await admin.GetAsync(Api + "/admin")).IsSuccessStatusCode &&
            (await pc.GetAsync(Api + "/admin")).StatusCode == HttpStatusCode.Forbidden,
            "Client page is accessible and administration is local only");
        using var panel = await admin.GetAsync("/api/monitor");
        var markup = await panel.Content.ReadAsStringAsync();
        check(panel.IsSuccessStatusCode && panel.Headers.CacheControl?.NoStore == true &&
            panel.Headers.GetValues("Content-Security-Policy").Single().Contains("frame-ancestors 'none'") &&
            markup == await admin.GetStringAsync(Api + "/admin") && markup.Contains("function createMonitor(") &&
            markup.Contains("Состояние сервера") && !markup.Contains("/* MONITOR_") && !markup.Contains(key) &&
            !markup.Contains("<script src") && !markup.Contains("/clark-editor/"),
            "Both local entry points serve the standalone embedded panel, without secrets or Editor");
        const string health = "/api/monitor/status";
        pc.DefaultRequestHeaders.Add("X-Clark-Admin", key);
        check((await pc.GetAsync("/api/monitor")).StatusCode == HttpStatusCode.Forbidden &&
            (await pc.GetAsync(health)).StatusCode == HttpStatusCode.Forbidden &&
            (await admin.GetAsync(health)).StatusCode == HttpStatusCode.Forbidden,
            "The panel is local only and server details require a key even on localhost");
        pc.DefaultRequestHeaders.Remove("X-Clark-Admin");
        if (admin.DefaultRequestHeaders.Host == "localhost")
            await RegistrationBrowserSmoke.Run(markup, check);
        check((await Status(admin)).GetProperty("state").GetString() == "server" &&
            (await Post(admin, "request")).StatusCode == HttpStatusCode.Forbidden,
            "A server cannot enroll its profile as a classroom client");
        check((await admin.GetAsync(Api + "/list")).StatusCode == HttpStatusCode.Forbidden,
            "The local server role alone cannot read browser registrations");
        admin.DefaultRequestHeaders.Add("X-Clark-Admin", Token());
        check((await admin.GetAsync(Api + "/list")).StatusCode == HttpStatusCode.Forbidden &&
            (await admin.GetAsync(health)).StatusCode == HttpStatusCode.Forbidden,
            "Incorrect administration key is rejected");
        admin.DefaultRequestHeaders.Remove("X-Clark-Admin");
        admin.DefaultRequestHeaders.Add("X-Clark-Admin", key);
        var report = await admin.GetFromJsonAsync<JsonElement>(health);
        var capabilities = await admin.GetFromJsonAsync<JsonElement>("/api/capabilities");
        check(report.GetProperty("serverName").GetString() == Environment.MachineName &&
            report.GetProperty("serverVersion").GetString() == typeof(JobApi).Assembly.GetName().Version!.ToString(3) &&
            report.GetProperty("station").GetProperty("context").GetString() ==
                capabilities.GetProperty("station").GetProperty("context").GetString() &&
            !report.GetRawText().Contains(key) && report.GetProperty("adminPanelAvailable").GetBoolean(),
            "One local key obtains the server status and the current queue context");
        check((await pc.PostAsync(Api + "/request", null)).StatusCode == HttpStatusCode.Forbidden &&
            (await Post(pc, "request", origin: "https://other.example")).StatusCode == HttpStatusCode.Forbidden,
            "Missing and foreign origins cannot register a browser");
        pc.DefaultRequestHeaders.Remove("X-Clark-Request");
        check((await Post(pc, "request")).StatusCode == HttpStatusCode.Forbidden,
            "Registration requires an explicit same-site request marker");
        pc.DefaultRequestHeaders.Add("X-Clark-Request", "1");
        pc.DefaultRequestHeaders.Add("Sec-Fetch-Site", "cross-site");
        check((await Post(pc, "request")).StatusCode == HttpStatusCode.Forbidden,
            "A cross-site request cannot register a browser");
        pc.DefaultRequestHeaders.Remove("Sec-Fetch-Site");
        pc.DefaultRequestHeaders.UserAgent.ParseAdd("Chrome/130.0");
        var unrecognized = Cookie + Token();
        pc.DefaultRequestHeaders.Add("Cookie", unrecognized);
        var pending = await Request(pc);
        check(pending.Cookie != unrecognized, "Unknown client-provided tokens are replaced");
        using var repeated = await Post(pc, "request");
        check(repeated.IsSuccessStatusCode &&
            (await repeated.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString() == pending.Id,
            "A repeat click on registration retrieves the same pending application");
        var list = await admin.GetFromJsonAsync<JsonElement>(Api + "/list");
        var application = list.GetProperty("registrations").EnumerateArray().Single();
        check(application.GetProperty("id").GetString() == pending.Id &&
            application.GetProperty("browser").GetString() == "Google Chrome" &&
            list.GetProperty("stations").GetArrayLength() == 2 &&
            !list.GetRawText().Contains(pending.Cookie[Cookie.Length..]) && !list.GetRawText().Contains(key),
            "Local administrator sees the public request identifier and selectable seats without credentials");
        var approval = new { id = pending.Id, room = "A101", name = "PC01", lesson = "L01" };
        check((await Post(admin, "approve", approval, "null")).StatusCode == HttpStatusCode.Forbidden &&
            (await Status(pc)).GetProperty("state").GetString() == "pending",
            "An opaque Origin cannot approve a pending request even with a valid administrator key");
        pc.DefaultRequestHeaders.Add("X-Clark-Admin", key);
        check((await pc.GetAsync(Api + "/list")).StatusCode == HttpStatusCode.Forbidden &&
            (await Post(pc, "approve", approval)).StatusCode == HttpStatusCode.Forbidden &&
            (await Post(pc, "revoke", new { id = pending.Id, state = "pending" })).StatusCode == HttpStatusCode.Forbidden,
            "A remote browser cannot act as administrator even with a valid key");
        pc.DefaultRequestHeaders.Remove("X-Clark-Admin");
        check((await Post(admin, "approve", approval, "https://other.example")).StatusCode == HttpStatusCode.Forbidden &&
            (await Post(admin, "approve", approval with { lesson = "L99" })).StatusCode == HttpStatusCode.Conflict &&
            (await Post(admin, "approve", approval with { name = "Unknown" })).StatusCode == HttpStatusCode.Conflict,
            "Foreign origin, stale lesson and unknown station cannot approve a browser");
        await Revoke(pending.Id, "pending");
        check((await Status(pc)).GetProperty("state").GetString() == "revoked" &&
            (await Post(admin, "approve", approval)).StatusCode == HttpStatusCode.Conflict,
            "A rejected pending request cannot later be approved");
    }

    public async Task<(string Id, string Cookie)> Enroll(HttpClient client, string name)
    {
        var request = await Request(client);
        var approval = new { id = request.Id, room = "A101", name, lesson = "L01" };
        using var response = await Post(admin, "approve", approval);
        var status = await Status(client);
        check(response.StatusCode == HttpStatusCode.NoContent && status.GetProperty("state").GetString() == "registered"
            && status.GetProperty("station").GetProperty("name").GetString() == name,
            "The browser sees the approved workstation without re-entering any code");
        check((await Post(admin, "approve", approval)).StatusCode == HttpStatusCode.Conflict &&
            (await Post(admin, "revoke", new { id = request.Id, state = "pending" })).StatusCode == HttpStatusCode.Conflict,
            "Stale administrator actions cannot change an approved registration");
        return request;
    }

    public async Task Revoke(string id, string state = "registered")
    {
        using var response = await Post(admin, "revoke", new { id, state });
        check(response.StatusCode == HttpStatusCode.NoContent, $"Revoke one {state} browser registration");
    }
}
