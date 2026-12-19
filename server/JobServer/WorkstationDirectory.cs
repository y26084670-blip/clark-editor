using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Clark.JobServer;

public sealed record StationInfo(string Room, string Name, string Lesson, string? Group, string? Details)
{
    // Set only by the directory, never read from JSON or written to station.json.
    internal bool IsImplicitServer { get; init; }
}

// A null role means that the network interfaces could not be inspected.
internal readonly record struct WorkstationMatch(bool? IsServerHost, StationInfo? Station);

// Only the administrator supplies host names. Neither the browser nor reverse DNS selects an owner.
public sealed class WorkstationDirectory
{
    private sealed record Entry(StationInfo Station, string? Dns, IPAddress? Ip, bool Local = false);
    public readonly record struct LinkAddress(IPAddress Address, string Name, string InterfaceId);
    private sealed record Snapshot(byte[] Table, long Start, Dictionary<IPAddress, StationInfo?> Map,
        StationInfo Local, LinkAddress[]? Links);

    private readonly string path;
    private readonly Func<string, CancellationToken, Task<IPAddress[]>> lookup;
    private readonly Func<long> milliseconds;
    private readonly Func<IEnumerable<IPAddress>> localAddresses;
    private readonly Func<IEnumerable<LinkAddress>> linkAddresses;
    private readonly SemaphoreSlim refresh = new(1, 1);
    private Snapshot? current;

    public WorkstationDirectory(string path)
        : this(path, Dns.GetHostAddressesAsync, () => Environment.TickCount64) { }

    public WorkstationDirectory(string path, Func<string, CancellationToken, Task<IPAddress[]>> lookup,
        Func<long> milliseconds, Func<IEnumerable<IPAddress>>? localAddresses = null,
        Func<IEnumerable<LinkAddress>>? linkAddresses = null)
    {
        this.path = Path.GetFullPath(path);
        this.lookup = lookup;
        this.milliseconds = milliseconds;
        this.localAddresses = localAddresses ?? ActiveAddresses;
        this.linkAddresses = linkAddresses ?? ActiveLinks;
    }

    public static void ValidateFile(string path) => Parse(ReadTable(path));

    private static byte[] ReadTable(string path)
    {
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
            throw new InvalidDataException("Выберите обычный файл таблицы рабочих мест.");
        using var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete);
        if (stream.Length is < 1 or > 1_048_576)
            throw new InvalidDataException("Нужна непустая таблица рабочих мест размером до 1 МиБ.");
        var bytes = new byte[stream.Length];
        stream.ReadExactly(bytes);
        return bytes;
    }

    public async Task<StationInfo?> ResolveAsync(IPAddress peer, CancellationToken token) =>
        (await ResolvePeerAsync(peer, token)).Station;

    internal async Task<WorkstationMatch> ResolvePeerAsync(IPAddress peer, CancellationToken token, string? zone = null)
    {
        var ip = Normalize(peer);
        LinkAddress[]? links = null;
        // Check interfaces on every request, independently of table validity and DNS caching.
        // A server with a broken table still must not launch a local calculation in Editor.
        try
        {
            if (ip.IsIPv6LinkLocal)
            {
                links = linkAddresses().ToArray();
                var scoped = OnServerLink(ip, zone, links);
                if (scoped == null) return default;
                ip = scoped;
            }
            var snapshot = await ReadSnapshotAsync(token, links);
            bool isServer = links != null ? links.Any(link => ip.Equals(link.Address)) :
                IsLocalLoopback(ip) || (IsUnicast(ip) && localAddresses().Any(address => ip.Equals(Normalize(address))));
            if (snapshot == null) return new(isServer, null);
            if (isServer) return new(true, snapshot.Map.ContainsKey(ip) ? null : snapshot.Local);
            return new(false, snapshot.Map.GetValueOrDefault(ip));
        }
        catch (Exception ex) when (ex is IOException or NetworkInformationException or SocketException
            or PlatformNotSupportedException or UnauthorizedAccessException or System.Security.SecurityException)
        {
            // An unknown interface assignment cannot be trusted as a classroom station.
            return default;
        }
    }

    // Re-read the local table even on a DNS cache hit. A replaced, missing, or invalid table
    // must not authorize requests under the previous lesson. A single refresh serves all peers.
    private async Task<Snapshot?> ReadSnapshotAsync(CancellationToken token, LinkAddress[]? links)
    {
        await refresh.WaitAsync(token);
        try
        {
            var bytes = ReadTable(path);
            long now = milliseconds();
            // Interface indices can be reused. A cached DNS answer for one
            // adapter must never be reused after it has been replaced.
            if (current == null || !bytes.AsSpan().SequenceEqual(current.Table) ||
                (links != null && (current.Links == null || !links.SequenceEqual(current.Links))) ||
                now - current.Start is < 0 or >= 30_000)
            {
                current = null;
                var entries = Parse(bytes);
                var map = await ResolveNamesAsync(entries);
                if (links != null && !links.SequenceEqual(linkAddresses())) return null;
                if (!bytes.AsSpan().SequenceEqual(ReadTable(path))) return null;
                // Older classroom tables can omit the server. Use the first room and its
                // current lesson without modifying the file or reusing a client's identity.
                var local = entries.SingleOrDefault(e => e.Local)?.Station
                    ?? (entries[0].Station with { Name = "SERVER", IsImplicitServer = true });
                current = new(bytes, now, map, local, links);
            }
            token.ThrowIfCancellationRequested();
            return current;
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException
            or System.Security.SecurityException or NetworkInformationException or SocketException
            or PlatformNotSupportedException)
        {
            current = null;
            return null;
        }
        finally { refresh.Release(); }
    }

    private static IPAddress Normalize(IPAddress address) =>
        address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;

    internal static bool IsLocalLoopback(IPAddress address) =>
        IPAddress.Loopback.Equals(Normalize(address)) || IPAddress.IPv6Loopback.Equals(address);

    private static IEnumerable<NetworkInterface> ActiveInterfaces() =>
        NetworkInterface.GetAllNetworkInterfaces()
            .Where(n => n.OperationalStatus == OperationalStatus.Up && n.NetworkInterfaceType != NetworkInterfaceType.Loopback);

    private static IEnumerable<IPAddress> ActiveAddresses() => ActiveInterfaces()
        .SelectMany(n => n.GetIPProperties().UnicastAddresses)
        .Select(u => u.Address);

    private static IEnumerable<LinkAddress> ActiveLinks()
    {
        foreach (var adapter in ActiveInterfaces())
        {
            if (!adapter.Supports(NetworkInterfaceComponent.IPv6)) continue;
            var properties = adapter.GetIPProperties();
            foreach (var entry in properties.UnicastAddresses)
            {
                var ip = entry.Address;
                if (!ip.IsIPv6LinkLocal) continue;
                int index = properties.GetIPv6Properties().Index;
                if (index <= 0 || (ip.ScopeId != 0 && ip.ScopeId != index)) continue;
                yield return new(new IPAddress(ip.GetAddressBytes(), index), adapter.Name, adapter.Id);
            }
        }
    }

    private static IPAddress? OnServerLink(IPAddress address, string? zone, LinkAddress[] links)
    {
        // Caddy sends the socket's zone on this host, not the client's interface number.
        // Accept an index or a friendly name only when both interpretations agree.
        long index = address.ScopeId;
        if (zone != null && zone.All(char.IsAsciiDigit))
        {
            if (!uint.TryParse(zone, out var value) || value == 0) return null;
            index = value;
        }
        if (index == 0 && zone == null) return null;
        string? id = null;
        foreach (var link in links)
        {
            long scope = link.Address.ScopeId;
            if (scope != index && !string.Equals(zone, link.Name, StringComparison.OrdinalIgnoreCase)) continue;
            if (scope <= 0 || (index != 0 && index != scope) ||
                (id != null && id != link.InterfaceId)) return null;
            index = scope;
            id = link.InterfaceId;
        }
        if (id == null || links.Any(link => link.Address.ScopeId == index && link.InterfaceId != id)) return null;
        return new IPAddress(address.GetAddressBytes(), index);
    }

    private static bool IsUnicast(IPAddress ip) => ip.AddressFamily == AddressFamily.InterNetwork
        ? ip.GetAddressBytes()[0] is > 0 and < 224
        : !ip.Equals(IPAddress.IPv6Any) && !ip.IsIPv6Multicast && (ip.ScopeId == 0 || ip.IsIPv6LinkLocal);

    private async Task<Dictionary<IPAddress, StationInfo?>> ResolveNamesAsync(List<Entry> entries)
    {
        var map = new Dictionary<IPAddress, StationInfo?>();
        void Add(IPAddress address, StationInfo station)
        {
            // A collision remains denied even if a third station resolves to that address.
            if (!map.TryAdd(address, station) && map[address] != station) map[address] = null;
        }

        foreach (var e in entries)
            if (e.Ip != null) Add(e.Ip, e.Station);
        using var batch = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        await Parallel.ForEachAsync(entries.Where(e => e.Dns != null),
            new ParallelOptions { MaxDegreeOfParallelism = 32 }, async (e, _) =>
        {
            if (batch.IsCancellationRequested) return;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(batch.Token);
            timeout.CancelAfter(TimeSpan.FromMilliseconds(1500));
            try
            {
                var addresses = await lookup(e.Dns!, timeout.Token).WaitAsync(timeout.Token);
                lock (map)
                    foreach (var ip in addresses.Select(Normalize).Where(IsUnicast))
                    {
                        // IPAddress equality includes ScopeId. Never turn a bare
                        // link-local result into a wildcard across different LANs.
                        if (!ip.IsIPv6LinkLocal || ip.ScopeId != 0) Add(ip, e.Station);
                    }
            }
            catch (Exception ex) when (ex is SocketException or OperationCanceledException or ArgumentException
                or TimeoutException or IOException)
            {
                // A failed lookup grants no address. Never carry DNS answers over from a previous map.
            }
        });
        return map;
    }

    private static readonly Regex Code = new(@"\A[A-Za-z0-9][A-Za-z0-9_-]{0,31}\z");
    private static readonly Regex Label = new(@"\A[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\z");

    internal static bool IsDnsName(string host) => host.Length <= 253 && !IPAddress.TryParse(host, out _) &&
        host.Split('.').All(part => Label.IsMatch(part));

    private static void Fields(JsonElement item, params string[] names)
    {
        if (item.ValueKind != JsonValueKind.Object || item.EnumerateObject().Any(p => !names.Contains(p.Name)))
            throw new InvalidDataException($"Ожидается объект с допустимыми полями {string.Join(", ", names)}.");
    }

    private static string? Text(JsonElement item, string field)
    {
        if (!item.TryGetProperty(field, out var value)) return null;
        if (value.ValueKind != JsonValueKind.String)
            throw new InvalidDataException($"В поле {field} нужна строка.");
        return value.GetString();
    }

    private static string Id(JsonElement item, string field, string? fallback = null)
    {
        string? value = Text(item, field) ?? fallback;
        if (value == null || !Code.IsMatch(value))
            throw new InvalidDataException($"В поле {field} нужны 1–32 символа A–Z, a–z, 0–9, _ или -. Первый символ — буква или цифра.");
        return value;
    }

    private static JsonElement.ArrayEnumerator Items(JsonElement item, string field)
    {
        if (!item.TryGetProperty(field, out var array) || array.ValueKind != JsonValueKind.Array ||
            array.GetArrayLength() == 0)
            throw new InvalidDataException($"Нужен непустой массив {field}.");
        return array.EnumerateArray();
    }

    private static List<Entry> Parse(ReadOnlyMemory<byte> data)
    {
        if (data.Span.StartsWith("\uFEFF"u8)) data = data[3..];
        try
        {
            using var json = JsonDocument.Parse(data, new JsonDocumentOptions { AllowDuplicateProperties = false });
            var root = json.RootElement;
            Fields(root, "schemaVersion", "rooms");
            if (!root.TryGetProperty("schemaVersion", out var schema) || schema.ValueKind != JsonValueKind.Number ||
                !schema.TryGetInt32(out int version) || version != 1)
                throw new InvalidDataException("В таблице рабочих мест требуется schemaVersion = 1.");

            var rooms = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var hosts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var addresses = new HashSet<IPAddress>();
            var result = new List<Entry>();
            bool hasLocal = false;
            foreach (var item in Items(root, "rooms"))
            {
                Fields(item, "room", "lesson", "group", "details", "stations");
                string room = Id(item, "room"), lesson = Id(item, "lesson", "main");
                string? group = Text(item, "group"), details = Text(item, "details");
                if (!rooms.Add(room)) throw new InvalidDataException($"Повторяется аудитория {room}.");
                var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var place in Items(item, "stations"))
                {
                    if (result.Count >= 1024) throw new InvalidDataException("Превышен предел 1024 рабочих мест.");
                    Fields(place, "name", "dns", "ip", "local");
                    var station = new StationInfo(room, Id(place, "name"), lesson, group, details);
                    var id = $"{room}/{station.Name}";
                    if (!names.Add(station.Name)) throw new InvalidDataException($"Повторяется рабочее место {id}.");
                    string? dns = Text(place, "dns"), ip = Text(place, "ip");
                    if (place.TryGetProperty("local", out var local))
                    {
                        if (local.ValueKind != JsonValueKind.True || dns != null || ip != null)
                            throw new InvalidDataException($"Для {id} допустимо только local=true без dns и ip.");
                        if (hasLocal)
                            throw new InvalidDataException("В таблице допускается только одно рабочее место с local=true.");
                        result.Add(new(station, null, null, true));
                        hasLocal = true;
                        continue;
                    }
                    if ((dns == null) == (ip == null))
                        throw new InvalidDataException($"Для {id} укажите один вариант — dns, ip или local=true.");
                    if (dns != null)
                    {
                        string host = dns.EndsWith('.') ? dns[..^1] : dns;
                        if (!IsDnsName(host))
                            throw new InvalidDataException($"Недопустимое DNS-имя для {id}.");
                        if (!hosts.Add(host)) throw new InvalidDataException($"Повторяется DNS-имя для {id}.");
                        result.Add(new(station, dns, null));
                    }
                    else
                    {
                        if (!IPAddress.TryParse(ip, out var address) || ip!.Contains('%') || ip.Contains('[') ||
                            (address.AddressFamily == AddressFamily.InterNetwork && ip != address.ToString()) ||
                            !IsUnicast(Normalize(address)))
                            throw new InvalidDataException($"Недопустимый IP-адрес для {id}.");
                        address = Normalize(address);
                        if (!addresses.Add(address)) throw new InvalidDataException($"Повторяется IP-адрес для {id}.");
                        result.Add(new(station, null, address));
                    }
                }
            }
            return result;
        }
        catch (JsonException ex)
        {
            throw new InvalidDataException($"Неверный JSON таблицы рабочих мест, строка {(ex.LineNumber ?? 0) + 1}.", ex);
        }
        catch (InvalidOperationException ex)
        {
            throw new InvalidDataException("Проверьте кодировку UTF-8 и строки JSON таблицы рабочих мест.", ex);
        }
    }
}
