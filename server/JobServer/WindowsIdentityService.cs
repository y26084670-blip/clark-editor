using System.Security.Principal;
using System.Runtime.Versioning;
using System.Text.RegularExpressions;

namespace Clark.JobServer;

public sealed record JobOwner(string Id, string GroupCode, StationInfo? Station = null)
{
    // A public change detector for stale tabs. Only the server determines the actual owner.
    public string? Context { get; } = Station == null ? null : Convert.ToHexString(
        System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(Id)));

    public static JobOwner ForStation(StationInfo place)
    {
        // IDs cannot contain ":" and never overlap Windows SIDs. DNS, IP and notes may change.
        // Keep all explicit station IDs stable. A synthetic SERVER must never inherit the
        // results of a present or former classroom PC with the same room, name and lesson.
        string prefix = place.IsImplicitServer ? "server" : "station";
        string key = $"{prefix}:{place.Room}:{place.Name}:{place.Lesson}".ToUpperInvariant();
        return new(key, "R-" + place.Room.ToUpperInvariant(), place);
    }
}
public interface IJobIdentity
{
    string AccessMode => "domain";
    JobOwner? Resolve(HttpContext context);
}

// Only the identity established by IIS is trusted. No client-supplied names or groups.
public sealed class WindowsIdentityService(JobServerOptions options) : IJobIdentity
{
    public JobOwner? Resolve(HttpContext context)
    {
        return OperatingSystem.IsWindows() && context.User.Identity is WindowsIdentity identity
            ? FromIdentity(identity, options) : null;
    }

    [SupportedOSPlatform("windows")]
    internal static JobOwner? FromIdentity(WindowsIdentity identity, JobServerOptions options)
    {
        if (!identity.IsAuthenticated || identity.User == null) return null;
        var principal = new WindowsPrincipal(identity);
        foreach (var group in options.Groups.OrderBy(pair => pair.Key, StringComparer.Ordinal))
        {
            if (Regex.IsMatch(group.Key, @"^G[A-Za-z0-9_-]{1,30}$") &&
                !string.IsNullOrWhiteSpace(group.Value) && principal.IsInRole(group.Value))
                return new(identity.User.Value, group.Key);
        }
        return null;
    }
}
