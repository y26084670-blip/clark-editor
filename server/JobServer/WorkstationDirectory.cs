using System.Net;
using System.Net.Sockets;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Clark.JobServer;

public sealed record StationInfo(string Room, string Name, string Lesson, string? Group, string? Details);

// Only the administrator supplies host names. Neither the browser nor reverse DNS selects an owner.
public sealed class WorkstationDirectory
{
    private sealed record Entry(StationInfo Station, string? Dns, IPAddress? Ip);
    private sealed record Snapshot(byte[] Table, long Start, Dictionary<IPAddress, StationInfo?> Map);

    private readonly string path;
    private readonly Func<string, CancellationToken, Task<IPAddress[]>> lookup;
    private readonly Func<long> milliseconds;
    private readonly SemaphoreSlim refresh = new(1, 1);
    private Snapshot? current;

    public WorkstationDirectory(string path)
        : this(path, Dns.GetHostAddressesAsync, () => Environment.TickCount64) { }

    public WorkstationDirectory(string path, Func<string, CancellationToken, Task<IPAddress[]>> lookup,
        Func<long> milliseconds)
    {
        this.path = Path.GetFullPath(path);
        this.lookup = lookup;
        this.milliseconds = milliseconds;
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

    // Re-read the local table even on a DNS cache hit. A replaced, missing, or invalid table
    // must not authorize requests under the previous lesson. A single refresh serves all peers.
    public async Task<StationInfo?> ResolveAsync(IPAddress peer, CancellationToken token)
    {
        await refresh.WaitAsync(token);
        try
        {
            var bytes = ReadTable(path);
            long now = milliseconds();
            if (current == null || !bytes.AsSpan().SequenceEqual(current.Table) ||
                now - current.Start is < 0 or >= 30_000)
            {
                current = null;
                var entries = Parse(bytes);
                var map = await ResolveNamesAsync(entries);
                if (!bytes.AsSpan().SequenceEqual(ReadTable(path))) return null;
                current = new(bytes, now, map);
            }
            token.ThrowIfCancellationRequested();
            return current.Map.GetValueOrDefault(Normalize(peer));
        }
        catch (Exception ex) when (ex is IOException or InvalidDataException or UnauthorizedAccessException
            or System.Security.SecurityException)
        {
            current = null;
            return null;
        }
        finally { refresh.Release(); }
    }

    private static IPAddress Normalize(IPAddress address) =>
        address.IsIPv4MappedToIPv6 ? address.MapToIPv4() : address;

    private static bool IsUnicast(IPAddress ip) => ip.AddressFamily == AddressFamily.InterNetwork
        ? ip.GetAddressBytes()[0] is > 0 and < 224
        : !ip.Equals(IPAddress.IPv6Any) && !ip.IsIPv6Multicast && ip.ScopeId == 0;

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
                    foreach (var ip in addresses.Select(Normalize).Where(IsUnicast)) Add(ip, e.Station);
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
                    Fields(place, "name", "dns", "ip");
                    var station = new StationInfo(room, Id(place, "name"), lesson, group, details);
                    var id = $"{room}/{station.Name}";
                    if (!names.Add(station.Name)) throw new InvalidDataException($"Повторяется рабочее место {id}.");
                    string? dns = Text(place, "dns"), ip = Text(place, "ip");
                    if ((dns == null) == (ip == null))
                        throw new InvalidDataException($"Для {id} укажите ровно одно поле dns или ip.");
                    if (dns != null)
                    {
                        string host = dns.EndsWith('.') ? dns[..^1] : dns;
                        if (host.Length > 253 || IPAddress.TryParse(host, out _) ||
                            host.Split('.').Any(part => !Label.IsMatch(part)))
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
