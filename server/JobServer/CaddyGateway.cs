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

    public CaddyGateway(JobServerOptions options, IConfiguration config)
    {
        this.options = options;
        host = config["AllowedHosts"] ?? "";
        rootSha256 = config["Caddy:ClientRootSha256"] ?? "";
        string key = config["Caddy:ProxySecret"] ?? "";
        if (!options.Lan || Uri.CheckHostName(host) != UriHostNameType.Dns ||
            !Regex.IsMatch(key, @"\A[0-9A-Fa-f]{64}\z") || !Regex.IsMatch(rootSha256, @"\A[0-9A-Fa-f]{64}\z"))
            throw new InvalidOperationException("Set LAN, one DNS host, Caddy proxy secret and client CA SHA-256.");
        secret = Encoding.ASCII.GetBytes(key);
    }

    // Only the dedicated HTTPS site may supply the TLS certificate. Caddy replaces
    // both headers on every request. Never take a name, SID or group from HTTP.
    public async Task InvokeAsync(HttpContext context, RequestDelegate next)
    {
        var request = context.Request;
        var key = request.Headers["X-Clark-Proxy"];
        request.Headers.Remove("X-Clark-Proxy");
        if (!IPAddress.Loopback.Equals(context.Connection.RemoteIpAddress) ||
            !string.Equals(request.Host.Host, host, StringComparison.OrdinalIgnoreCase) ||
            request.Host.Port is not (null or 443) || key.Count != 1 || key[0]?.Length != secret.Length ||
            !CryptographicOperations.FixedTimeEquals(secret, Encoding.ASCII.GetBytes(key[0]!)) ||
            request.Headers["X-Forwarded-Proto"].ToString() != "https")
        {
            context.Response.StatusCode = StatusCodes.Status403Forbidden;
            return;
        }
        request.Scheme = "https";
        await next(context);
    }

    public JobOwner? Resolve(HttpContext context)
    {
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
