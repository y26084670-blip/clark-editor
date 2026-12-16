using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;

namespace Clark.JobServer;

// Credentials for the local transport never belong in the static GUI or the worker.
public sealed class CaddyGateway : IJobIdentity
{
    private readonly JobServerOptions options;
    private readonly byte[] secret;
    private readonly string rootSha256;
    private readonly string host;
    private readonly bool automatic;

    private readonly WorkstationDirectory? stations;
    public string AccessMode { get; }

    public CaddyGateway(JobServerOptions options, IConfiguration config, WorkstationDirectory? directory = null)
    {
        this.options = options;
        var hosts = (config["AllowedHosts"] ?? "").Split(';');
        host = hosts[0];
        rootSha256 = config["Caddy:ClientRootSha256"] ?? "";
        AccessMode = config["Caddy:AccessMode"] ?? "domain";
        var certificateMode = config["Caddy:CertificateMode"] ?? "external";
        automatic = certificateMode == "auto";
        if (automatic)
        {
            // Only the classroom template serves an additional localhost origin.
            bool localOnly = host.Equals("localhost", StringComparison.OrdinalIgnoreCase);
            if (AccessMode != "workstation" || !WorkstationDirectory.IsDnsName(host) ||
                (localOnly ? hosts.Length != 1
                           : hosts.Length != 2 || !hosts[1].Equals("localhost", StringComparison.OrdinalIgnoreCase)))
                throw new InvalidOperationException("Automatic classroom HTTPS requires a DNS name and localhost.");
        }
        else if (certificateMode != "external" || hosts.Length != 1)
            throw new InvalidOperationException("External HTTPS requires one configured host.");
        if (AccessMode == "workstation")
            stations = directory ?? new WorkstationDirectory(Path.Combine(AppContext.BaseDirectory, "workstations.json"));
        else if (AccessMode != "domain" || !Regex.IsMatch(rootSha256, @"\A[0-9A-Fa-f]{64}\z"))
            throw new InvalidOperationException("Set Caddy access mode and the domain client CA SHA-256 if applicable.");
        string key = config["Caddy:ProxySecret"] ?? "";
        if (!options.Lan || Uri.CheckHostName(host) != UriHostNameType.Dns ||
            !Regex.IsMatch(key, @"\A[0-9A-Fa-f]{64}\z"))
            throw new InvalidOperationException("Set LAN, one DNS host and Caddy proxy secret.");
        secret = Encoding.ASCII.GetBytes(key);
    }

    // Only the local, authenticated proxy supplies a certificate or the TCP peer.
    // Caddy overwrites its mode-specific header. Never use X-Forwarded-For for a station.
    public async Task InvokeAsync(HttpContext context, RequestDelegate next)
    {
        var request = context.Request;
        var key = request.Headers["X-Clark-Proxy"];
        request.Headers.Remove("X-Clark-Proxy");
        bool localhost = automatic && string.Equals(request.Host.Host, "localhost", StringComparison.OrdinalIgnoreCase);
        if (!IPAddress.Loopback.Equals(context.Connection.RemoteIpAddress) ||
            (!localhost && !string.Equals(request.Host.Host, host, StringComparison.OrdinalIgnoreCase)) ||
            request.Host.Port is not (null or 443) || key.Count != 1 || key[0]?.Length != secret.Length ||
            !CryptographicOperations.FixedTimeEquals(secret, Encoding.ASCII.GetBytes(key[0]!)) ||
            request.Headers["X-Forwarded-Proto"].ToString() != "https")
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        request.Scheme = "https";
        if (stations != null)
        {
            var peers = request.Headers["X-Clark-Peer"];
            request.Headers.Remove("X-Clark-Peer");
            request.Headers.Remove("X-Clark-Cert");
            IPAddress? peer = peers.Count == 1 && IPAddress.TryParse(peers[0], out var address) ? address : null;
            // The upstream TCP connection always comes from Caddy. Only its original
            // peer header can establish that a localhost request actually used loopback.
            if (localhost && (peer == null || !WorkstationDirectory.IsLocalLoopback(peer)))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }
            if (peer != null)
                context.Items[typeof(WorkstationMatch)] = await stations.ResolvePeerAsync(peer, context.RequestAborted);
        }
        await next(context);
    }

    public JobOwner? Resolve(HttpContext context)
    {
        if (stations != null)
            return context.Items[typeof(WorkstationMatch)] is WorkstationMatch { Station: { } station }
                ? JobOwner.ForStation(station) : null;
        var cert = context.Request.Headers["X-Clark-Cert"];
        if (cert.Count != 1 || cert[0] is not { Length: > 0 and <= 24000 } encoded) return null;
        try
        {
            var der = Convert.FromBase64String(encoded);
            using var leaf = X509CertificateLoader.LoadCertificate(der);
            if (!leaf.RawDataMemory.Span.SequenceEqual(der)) return null;
            return DomainCertificate.Resolve(leaf, rootSha256, options);
        }
        catch (Exception ex) when (ex is FormatException or CryptographicException or ArgumentException)
        {
            return null;
        }
    }
}
