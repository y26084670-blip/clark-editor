using System.Net;
using System.Net.Sockets;
using System.Text;
using Clark.JobServer;

public static class WorkstationDirectoryTests
{
    public static async Task Run()
    {
        var root = Directory.CreateTempSubdirectory("clark-workstations-");
        try { await RunIn(Path.Combine(root.FullName, "workstations.json")); }
        finally { root.Delete(recursive: true); }
    }

    private static async Task RunIn(string path)
    {
        var seat = IPAddress.Parse("192.0.2.10");
        var other = IPAddress.Parse("192.0.2.11");
        var next = IPAddress.Parse("192.0.2.12");
        var ipv6 = IPAddress.Parse("2001:db8::1");
        const string example = """
            {"schemaVersion":1,"rooms":[
              {"room":"A101","lesson":"L01","group":"ЭМ-21","details":"Поле","stations":[
                {"name":"Pc01","dns":"Pc01.Class.Example"},
                {"name":"PC02","ip":"192.0.2.11"},
                {"name":"PC03","dns":"offline.class.example"}]},
              {"room":"A102","stations":[{"name":"PC01","ip":"2001:db8::1"}]}
            ]}
            """;

        static void Check(bool success, string label)
        {
            if (!success) throw new InvalidOperationException(label);
            Console.WriteLine($"PASS workstation: {label}");
        }

        void Invalid(string data, string label)
        {
            File.WriteAllText(path, data);
            try { WorkstationDirectory.ValidateFile(path); }
            catch (InvalidDataException ex) when (ex.Message.Length > 0) { Check(true, label); return; }
            throw new InvalidOperationException($"Unexpectedly accepted {label}");
        }

        long ms = 0;
        int calls = 0;
        var answers = new Dictionary<string, IPAddress[]>(StringComparer.OrdinalIgnoreCase)
        {
            ["pc01.class.example"] = [seat, seat.MapToIPv6()]
        };
        Task<IPAddress[]> Lookup(string name, CancellationToken _)
        {
            Interlocked.Increment(ref calls);
            return answers.TryGetValue(name, out var values)
                ? Task.FromResult(values)
                : Task.FromException<IPAddress[]>(new SocketException((int)SocketError.HostNotFound));
        }

        var directory = new WorkstationDirectory(path, Lookup, () => ms, () => []);
        Task<StationInfo?> Identify(IPAddress ip) => directory.ResolveAsync(ip, CancellationToken.None);
        Check(await Identify(seat) == null, "missing file grants nothing");
        File.WriteAllText(path, example, Encoding.UTF8);
        WorkstationDirectory.ValidateFile(path);
        Check(calls == 0, "offline validation does not resolve DNS");
        var requests = await Task.WhenAll(Enumerable.Range(0, 20).Select(_ => Identify(seat)));
        Check(requests.All(x => x == new StationInfo("A101", "Pc01", "L01", "ЭМ-21", "Поле")) && calls == 2,
            "one DNS refresh, display names and lesson metadata preserved");
        Check(await Identify(seat.MapToIPv6()) == requests[0], "IPv4 peer mapped to IPv6");
        Check((await Identify(other))?.Name == "PC02", "static station survives an unrelated lookup failure");
        Check(await Identify(ipv6) == new StationInfo("A102", "PC01", "main", null, null),
            "IPv6, default lesson, same station name in another room");
        Check(await Identify(next) == null && calls == 2, "unknown peer triggers no extra lookups");
        answers["pc01.class.example"] = [next, ipv6];
        ms = 29_999;
        Check((await Identify(seat))?.Name == "Pc01" && calls == 2, "bounded DNS cache");
        ms = 30_000;
        Check(await Identify(seat) == null && (await Identify(next))?.Name == "Pc01" && calls == 4,
            "changed assignment replaces previous address at expiry");
        Check(await Identify(ipv6) == null, "ambiguous DNS and static assignment denied");
        answers["offline.class.example"] = [next.MapToIPv6()];
        ms += 30_000;
        Check(await Identify(next) == null && (await Identify(other))?.Name == "PC02",
            "ambiguous DNS and DNS assignment denied without disabling unrelated seats");
        answers.Remove("offline.class.example");
        ms += 30_000;
        Check((await Identify(next))?.Name == "Pc01", "resolved ambiguity restores the unshared address");
        answers.Clear();
        ms += 30_000;
        Check(await Identify(next) == null, "DNS failure cannot extend an expired mapping");

        var linkA = IPAddress.Parse("fe80::a%17");
        var linkB = IPAddress.Parse("fe80::a%21");
        var localA = IPAddress.Parse("fe80::1%17");
        var localB = IPAddress.Parse("fe80::1%21");
        var firstLink = new WorkstationDirectory.LinkAddress(localA, "LAN", "nic-A");
        var secondLink = new WorkstationDirectory.LinkAddress(localB, "Класс 2", "nic-B");
        WorkstationDirectory.LinkAddress[] links = [firstLink, secondLink];
        var dual = new WorkstationDirectory(path, Lookup, () => ms, () => [], () => links);
        Task<StationInfo?> Match(IPAddress address) => dual.ResolveAsync(address, CancellationToken.None);
        answers["pc01.class.example"] = [seat, linkA, IPAddress.Parse("fd12::a"), IPAddress.Parse("fe80::e")];
        answers["offline.class.example"] = [linkB];
        Check(await Match(seat) == requests[0] && await Match(linkA) == requests[0] &&
            await Match(IPAddress.Parse("fd12::a")) == requests[0],
            "IPv4, ULA and scoped link-local IPv6 resolve to one workstation");
        Check((await Match(linkB))?.Name == "PC03" && await Match(IPAddress.Parse("fe80::a")) == null &&
            await Match(IPAddress.Parse("fe80::a%7")) == null && await Match(IPAddress.Parse("fe80::e%17")) == null,
            "identical link-local bytes on two interfaces are distinct, no missing or inferred zone");
        Check((await Match(localA))?.Name == "SERVER" && (await Match(localB))?.Name == "SERVER",
            "each active link-local server address keeps the local role");
        answers["offline.class.example"] = [linkA, localA, IPAddress.Parse("fe80::b%9")];
        ms += 30_000;
        Check(await Match(linkA) == null && await Match(localA) == null && await Match(seat) == requests[0] &&
            await Match(IPAddress.Parse("fe80::b%9")) == null, "DNS collisions and inactive interfaces deny only affected addresses");
        answers.Remove("offline.class.example");
        links = [secondLink];
        Check(await Match(linkA) == null && await Match(localA) == null, "disconnected link cannot use cached DNS");
        links = [firstLink, secondLink];
        ms += 30_000;
        Check(await Match(linkA) == requests[0], "reconnected link can resolve the classroom PC");
        answers.Clear();
        links = [firstLink with { InterfaceId = "replacement" }, secondLink];
        Check(await Match(linkA) == null, "reused IPv6 interface number cannot inherit a cached assignment");
        links = [firstLink];
        var switching = new WorkstationDirectory(path, (name, _) =>
        {
            links = [secondLink];
            return Task.FromResult(name.StartsWith("Pc01", StringComparison.Ordinal) ? new[] { linkA } : Array.Empty<IPAddress>());
        }, () => ms, () => [], () => links);
        Check(await switching.ResolveAsync(linkA, CancellationToken.None) == null,
            "change of adapter while looking up a name discards the snapshot");

        // A hot replacement with the same length and timestamp must take effect on the next request.
        var timestamp = File.GetLastWriteTimeUtc(path);
        File.WriteAllText(path + ".new", example.Replace("L01", "L02"), Encoding.UTF8);
        File.SetLastWriteTimeUtc(path + ".new", timestamp);
        File.Move(path + ".new", path, true);
        Check((await Identify(other))?.Lesson == "L02", "same-size atomic replacement changes the lesson");
        File.WriteAllText(path, "{");
        Check(await Identify(other) == null, "malformed update invalidates an existing assignment");
        File.WriteAllText(path, example);
        Check((await Identify(other))?.Lesson == "L01", "restoring the table restores access");
        File.Delete(path);
        Check(await Identify(other) == null, "file removal invalidates an existing assignment");
        File.WriteAllText(path, example);
        using (var locked = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            Check(await Identify(other) == null, "an unreadable table grants nothing");

        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var complete = new TaskCompletionSource<IPAddress[]>(TaskCreationOptions.RunContinuationsAsynchronously);
        var waiting = new WorkstationDirectory(path, (_, _) =>
        {
            started.TrySetResult();
            return complete.Task;
        }, () => ms, () => []);
        var pending = waiting.ResolveAsync(other, CancellationToken.None);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        File.WriteAllText(path, example.Replace("L01", "L03"));
        complete.SetResult([seat]);
        Check(await pending == null &&
            (await waiting.ResolveAsync(other, CancellationToken.None))?.Lesson == "L03",
            "table change during lookup denies old snapshot and reloads");
        var stalled = new WorkstationDirectory(path, (_, _) => new TaskCompletionSource<IPAddress[]>().Task, () => ms, () => []);
        Check((await stalled.ResolveAsync(other, CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(6)))?.Name == "PC02"
            && await stalled.ResolveAsync(seat, CancellationToken.None) == null, "DNS timeout is bounded and fail-closed");

        const string local = """
            {"schemaVersion":1,"rooms":[{"room":"A101","stations":[{"name":"PC01","local":true}]}]}
            """;
        File.WriteAllText(path, local);
        WorkstationDirectory.ValidateFile(path);
        IPAddress[] interfaces = [seat, ipv6];
        var localStation = new StationInfo("A101", "PC01", "main", null, null);
        int previousCalls = calls;
        directory = new WorkstationDirectory(path, Lookup, () => ms, () => interfaces);
        Check(await Identify(IPAddress.Loopback) == localStation && await Identify(IPAddress.IPv6Loopback) == localStation
            && await Identify(IPAddress.Loopback.MapToIPv6()) == localStation, "one local seat for both loopbacks");
        Check(JobOwner.ForStation((await Identify(IPAddress.Loopback))!).Id == "STATION:A101:PC01:MAIN",
            "existing explicit local station keeps its owner and history");
        Check(await Identify(seat.MapToIPv6()) == localStation && await Identify(ipv6) == localStation
            && await Identify(other) == null && await Identify(IPAddress.Parse("127.0.0.2")) == null && calls == previousCalls,
            "only active server addresses match local without DNS");
        interfaces = [other.MapToIPv6(), next];
        Check(await Identify(seat) == null && await Identify(ipv6) == null && await Identify(other) == localStation,
            "interface changes take effect immediately during the DNS cache interval");
        answers["pc01.class.example"] = [next, IPAddress.IPv6Loopback];
        var mixed = example.Replace("\"dns\":\"offline.class.example\"", "\"local\":true");
        File.WriteAllText(path, mixed);
        Check(await Identify(next) == null && await Identify(other) == null && await Identify(IPAddress.IPv6Loopback) == null
            && (await Identify(IPAddress.Loopback))?.Name == "PC03", "local collisions with DNS and static IP deny each shared address");
        interfaces = [seat];
        Check((await Identify(next))?.Name == "Pc01" && (await Identify(other))?.Name == "PC02"
            && (await Identify(seat))?.Name == "PC03", "local collisions are recomputed without caching old interface addresses");
        directory = new WorkstationDirectory(path, Lookup, () => ms, () => throw new SocketException());
        Check(await Identify(other) == null && (await Identify(IPAddress.Loopback))?.Name == "PC03",
            "an interface query failure cannot grant a potentially shared address");
        // The first valid room supplies the server lesson for legacy client-only tables.
        // A classroom PC called SERVER must not share its job history with this implicit seat.
        var legacy = example.Replace("Pc01\"", "SERVER\"");
        File.WriteAllText(path, legacy);
        answers["pc01.class.example"] = [next];
        directory = new WorkstationDirectory(path, Lookup, () => ms, () => interfaces);
        var implicitSeat = (await Identify(IPAddress.Loopback))!;
        Check(implicitSeat is { Room: "A101", Name: "SERVER", Lesson: "L01", Group: "ЭМ-21" } &&
            await Identify(seat) == implicitSeat && File.ReadAllText(path) == legacy,
            "legacy table grants an implicit server seat without rewriting the file");
        var implicitOwner = JobOwner.ForStation(implicitSeat);
        var classroomOwner = JobOwner.ForStation((await Identify(next))!);
        Check(classroomOwner.Id == "STATION:A101:SERVER:L01" && implicitOwner.Id != classroomOwner.Id &&
            implicitOwner.GroupCode == classroomOwner.GroupCode && implicitOwner.Context != classroomOwner.Context,
            "implicit server and same-name classroom PC have separate histories in the same room");
        interfaces = [next];
        Check(await Identify(next) == null && await Identify(seat) == null,
            "implicit server also refuses an interface address shared with a classroom PC");
        File.WriteAllText(path, legacy.Replace("L01", "L04"));
        var changed = (await Identify(IPAddress.IPv6Loopback))!;
        Check(changed.Lesson == "L04" && JobOwner.ForStation(changed).Context != implicitOwner.Context,
            "implicit server follows the lesson without retaining an earlier owner");
        File.WriteAllText(path, "{}");
        Check(await Identify(IPAddress.Loopback) == null, "invalid tables never grant an implicit server seat");

        Invalid(mixed.Replace("\"ip\":\"2001:db8::1\"", "\"local\":true"), "duplicate local across rooms");
        Invalid(local.Replace("true", "true,\"ip\":\"192.0.2.10\""), "local with IP");
        Invalid(local.Replace("true", "true,\"dns\":\"PC01\""), "local with DNS");
        foreach (string value in new[] { "false", "null", "1", "\"true\"" })
            Invalid(local.Replace("true", value), $"invalid local value {value}");
        Invalid("", "empty table");
        Invalid(example.Replace("\"rooms\"", "\"rooms\":[],\"rooms\""), "duplicate JSON property");
        Invalid(example.Replace("\"room\"", "\"Room\""), "unknown property");
        Invalid(example.Replace("\"schemaVersion\":1", "\"schemaVersion\":2"), "unsupported schema");
        Invalid(example.Replace("A102", "a101"), "duplicate room, case insensitive");
        Invalid(example.Replace("PC02", "pC01"), "duplicate station, case insensitive");
        Invalid(example.Replace("offline.class.example", "pc01.class.example."), "duplicate host name");
        Invalid(example.Replace("2001:db8::1", "::ffff:192.0.2.11"), "duplicate mapped address");
        Invalid(example.Replace("A101", "../A101"), "invalid room code");
        Invalid(example.Replace("L01", "-lesson"), "invalid lesson code");
        Invalid(example.Replace("Pc01", new string('A', 33)), "station name too long");
        Invalid(example.Replace("Pc01.Class.Example", "192.0.2.3"), "address in DNS field");
        Invalid(example.Replace("Pc01.Class.Example", "-bad.example"), "invalid DNS label");
        Invalid(example.Replace("192.0.2.11", "192.0.2.11:443"), "IP with port");
        Invalid(example.Replace("192.0.2.11", "192.0.2.011"), "ambiguous IPv4 octets");
        Invalid(example.Replace("192.0.2.11", "0.0.0.0"), "unspecified address");
        Invalid(example.Replace("2001:db8::1", "ff02::1"), "multicast address");
        Invalid(example.Replace("2001:db8::1", "fe80::a%1"), "scoped address");
        Invalid(example.Replace("\"ip\":\"192.0.2.11\"", "\"dns\":\"test\",\"ip\":\"192.0.2.11\""),
            "both address modes for one seat");
        Invalid(example.Replace(",\"ip\":\"192.0.2.11\"", ""), "missing address");
        Invalid(example.Replace("\"details\":\"Поле\"", "\"details\":45"), "non-text metadata");
        Invalid(new string(' ', 1_048_577), "oversize file");
    }
}
