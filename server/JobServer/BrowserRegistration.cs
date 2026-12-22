using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Clark.JobServer;

// Only CaddyGateway supplies the verified peer. The public application number
// is not a credential and no endpoint accepts a client-supplied workstation ID.
internal sealed class BrowserRegistration(WorkstationDirectory directory, RegistrationStore store, string keyPath)
{
    private const string Cookie = "__Host-ClarkStation";
    private sealed record Profile(string State, IPAddress? Peer, BrowserBinding? Binding = null);
    private sealed record Decision(string Id, string? State, string? Room, string? Name, string? Lesson);
    private static readonly Lazy<string> Page = new(() => Resource("Registration.html"));
    private static readonly Lazy<string> AdminPage = new(() => Resource("Administration.html")
        .Replace("/* MONITOR_JS */", Resource("Monitor.js"))
        .Replace("/* MONITOR_CSS */", Resource("Monitor.css")));

    private static string Resource(string name)
    {
        using var stream = typeof(BrowserRegistration).Assembly.GetManifestResourceStream(name)!;
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }

    internal static string? State(HttpContext http) => (http.Items[typeof(Profile)] as Profile)?.State;
    private static bool StorageError(Exception ex) =>
        ex is IOException or InvalidDataException or UnauthorizedAccessException or SqliteException
            or System.Security.SecurityException;

    internal void Identify(HttpContext http, IPAddress? peer, string? zone)
    {
        bool? local = peer == null ? null : directory.IsServer(peer, zone);
        StationInfo? station = null;
        var profile = new Profile("unavailable", peer);
        try
        {
            if (local == true)
            {
                station = directory.Resolve(true, null, null);
                profile = new("server", peer);
            }
            else if (local == false)
            {
                var binding = store.Find(http.Request.Cookies[Cookie]);
                if (binding is { State: "registered" })
                    station = directory.Resolve(false, binding.Room, binding.Name);
                if (binding?.State != "registered" || station != null)
                    profile = new(binding?.State ?? "unregistered", peer, binding);
            }
        }
        catch (Exception ex) when (StorageError(ex))
        {
            // Keep the host role even if the table is temporarily invalid. No fallback to IP.
        }
        http.Items[typeof(Profile)] = profile;
        http.Items[typeof(WorkstationMatch)] = new WorkstationMatch(local, station);
    }

    private static IResult Error(int status, string message) => Results.Json(new { message }, statusCode: status);
    private static IResult Denied() => Error(403, "Доступ запрещён. Проверьте адрес сервера и права доступа.");

    private static IResult ShowPage(HttpContext http, bool admin = false)
    {
        if (admin && http.Items[typeof(WorkstationMatch)] is not WorkstationMatch { IsServerHost: true })
            return Denied();
        http.Response.Headers.ContentSecurityPolicy = "default-src 'none'; script-src 'unsafe-inline'; " +
            "style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
        http.Response.Headers["Referrer-Policy"] = "no-referrer";
        return Results.Content((admin ? AdminPage : Page).Value, "text/html; charset=utf-8");
    }

    private static IResult Status(HttpContext http)
    {
        var profile = (Profile)http.Items[typeof(Profile)]!;
        var match = (WorkstationMatch)http.Items[typeof(WorkstationMatch)]!;
        return Results.Json(new
        {
            profile.State, id = profile.Binding?.Id, expiresAt = profile.Binding?.ExpiresAt,
            station = match.Station is { } s ? new { s.Room, s.Name, s.Lesson } : null
        });
    }

    private IResult Request(HttpContext http)
    {
        var profile = (Profile)http.Items[typeof(Profile)]!;
        if (profile.State is "pending" or "registered") return Status(http);
        if (profile.Peer == null || profile.State is "server" or "unavailable") return Denied();
        if (directory.RemoteSeats().Count == 0)
            return Error(409, "В таблице нет клиентских мест. Добавьте место в мастере на сервере.");
        var agent = http.Request.Headers.UserAgent.ToString();
        var browser = agent.Contains("Edg/") ? "Microsoft Edge" : agent.Contains("Chrome/") ? "Google Chrome" : "Браузер";
        string token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        var pending = store.Request(token, browser, profile.Peer.ToString());
        if (pending == null) return Error(429, "Много заявок. Дождитесь решения администратора и повторите попытку.");
        http.Response.Cookies.Append(Cookie, token, new CookieOptions
        {
            HttpOnly = true, Secure = true, SameSite = SameSiteMode.Lax, Path = "/",
            MaxAge = TimeSpan.FromDays(365), IsEssential = true
        });
        http.Items[typeof(Profile)] = new Profile("pending", profile.Peer, pending);
        return Status(http);
    }

    internal bool IsAdministrator(HttpContext http)
    {
        if (http.Items[typeof(WorkstationMatch)] is not WorkstationMatch { IsServerHost: true }) return false;
        var header = http.Request.Headers["X-Clark-Admin"];
        if (header.Count != 1 || header[0] is not { Length: 64 } supplied || !supplied.All(char.IsAsciiHexDigit))
            return false;
        var file = new FileInfo(keyPath);
        if (!file.Exists || file.Length != 64 || file.Attributes.HasFlag(FileAttributes.ReparsePoint)) return false;
        return CryptographicOperations.FixedTimeEquals(File.ReadAllBytes(keyPath), Encoding.ASCII.GetBytes(supplied));
    }

    private IResult List(HttpContext http)
    {
        if (!IsAdministrator(http)) return Denied();
        return Results.Json(new
        {
            stations = directory.RemoteSeats().Select(s => new { s.Room, s.Name, s.Lesson }),
            registrations = store.List()
        });
    }

    private async Task<IResult> Decide(HttpContext http, bool approve)
    {
        if (!IsAdministrator(http)) return Denied();
        if (http.Request.ContentLength is > 4096 || !http.Request.HasJsonContentType())
            return Error(400, "Проверьте формат запроса.");
        var limit = http.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>();
        if (limit is { IsReadOnly: false }) limit.MaxRequestBodySize = 4096;
        var data = await http.Request.ReadFromJsonAsync<Decision>(http.RequestAborted);
        if (data == null || string.IsNullOrEmpty(data.Id)) return Error(400, "Укажите номер заявки.");
        if (approve)
        {
            var seat = directory.Resolve(false, data.Room, data.Name);
            if (seat == null || seat.Lesson != data.Lesson)
                return Error(409, "Место или занятие изменилось. Обновите список.");
            if (store.Approve(data.Id, seat.Room, seat.Name)) return Results.NoContent();
        }
        else if (data.State != null && store.Revoke(data.Id, data.State)) return Results.NoContent();
        return Error(409, "Заявка уже обработана или срок истёк. Обновите список.");
    }

    internal void Map(WebApplication app, Func<HttpContext, IResult> serverStatus)
    {
        // Navigation from the wizard opens HTML only. The monitor obtains its
        // initial workstation context via the authenticated status endpoint.
        var api = app.MapGroup("/api");
        api.AddEndpointFilter(async (context, next) =>
        {
            var http = context.HttpContext;
            http.Response.Headers.CacheControl = "no-store";
            http.Response.Headers.XContentTypeOptions = "nosniff";
            var req = http.Request;
            if (!req.IsHttps || http.Items[typeof(Profile)] == null) return Denied();
            bool page = HttpMethods.IsGet(req.Method) && req.Path.Value?.TrimEnd('/') is
                "/api/registration" or "/api/registration/admin" or "/api/monitor";
            if (!page && (req.Headers["X-Clark-Request"] != "1" ||
                (req.Headers.TryGetValue("Sec-Fetch-Site", out var site) && site != "same-origin") ||
                ((HttpMethods.IsPost(req.Method) || req.Headers.ContainsKey("Origin")) &&
                 !string.Equals(req.Headers.Origin, "https://" + req.Host.Value, StringComparison.OrdinalIgnoreCase))))
                return Denied();
            try { return await next(context); }
            catch (Exception ex) when (ex is JsonException or BadHttpRequestException)
            { return Error(400, "Не удалось прочитать запрос."); }
            catch (Exception ex) when (StorageError(ex))
            {
                app.Logger.LogError(ex, "Workstation registration storage unavailable");
                return Error(503, "Проверьте доступ к таблице рабочих мест и базе регистраций.");
            }
        });
        api.MapGet("/monitor", (HttpContext http) => ShowPage(http, true));
        api.MapGet("/monitor/status", (HttpContext http) => IsAdministrator(http) ? serverStatus(http) : Denied());
        var group = api.MapGroup("/registration");
        group.MapGet("", (HttpContext http) => ShowPage(http));
        group.MapGet("/admin", (HttpContext http) => ShowPage(http, true));
        group.MapGet("/status", (HttpContext http) => Status(http));
        group.MapPost("/request", (HttpContext http) => Request(http));
        group.MapGet("/list", (HttpContext http) => List(http));
        group.MapPost("/approve", Task<IResult> (HttpContext http) => Decide(http, true));
        group.MapPost("/revoke", Task<IResult> (HttpContext http) => Decide(http, false));
    }
}
