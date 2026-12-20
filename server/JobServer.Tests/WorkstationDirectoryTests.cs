using System.Net;
using System.Net.Sockets;
using System.Text;
using Clark.JobServer;

public static class WorkstationDirectoryTests
{
    public static Task Run()
    {
        var root = Directory.CreateTempSubdirectory("clark-workstations-");
        try { RunIn(Path.Combine(root.FullName, "workstations.json")); return Task.CompletedTask; }
        finally { root.Delete(recursive: true); }
    }

    private static void RunIn(string path)
    {
        var seat = IPAddress.Parse("192.0.2.10");
        var other = IPAddress.Parse("192.0.2.11");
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

        IPAddress[] interfaces = [seat, ipv6];
        var localA = IPAddress.Parse("fe80::1%17");
        var localB = IPAddress.Parse("fe80::1%21");
        var firstLink = new WorkstationDirectory.LinkAddress(localA, "LAN", "nic-A");
        var secondLink = new WorkstationDirectory.LinkAddress(localB, "Класс 2", "nic-B");
        WorkstationDirectory.LinkAddress[] links = [firstLink, secondLink];
        var directory = new WorkstationDirectory(path, () => interfaces, () => links);
        StationInfo? Pc() => directory.Resolve(false, "a101", "pC01");
        StationInfo Local() => directory.Resolve(true, null, null)!;
        void Denied(string label)
        {
            try { Pc(); }
            catch (Exception ex) when (ex is IOException or InvalidDataException)
            { Check(true, label); return; }
            throw new InvalidOperationException(label);
        }

        Denied("missing file never grants access");
        File.WriteAllText(path, example, Encoding.UTF8);
        WorkstationDirectory.ValidateFile(path);
        Check(Pc() == new StationInfo("A101", "Pc01", "L01", "ЭМ-21", "Поле")
              && directory.Resolve(false, "A102", "PC01") == new StationInfo("A102","PC01","main",null,null)
              && directory.Resolve(false,"A103","PC01") == null, "legacy tables keep names and lesson in each room");
        Check(directory.IsServer(IPAddress.Loopback) == true && directory.IsServer(IPAddress.IPv6Loopback) == true
            && directory.IsServer(IPAddress.Loopback.MapToIPv6()) == true
            && directory.IsServer(seat.MapToIPv6()) == true && directory.IsServer(ipv6) == true
            && directory.IsServer(other) == false && directory.IsServer(IPAddress.Parse("127.0.0.2")) != true,
            "only service loopbacks and own active addresses mark the host");
        Check(directory.IsServer(localA) == true && directory.IsServer(localB) == true
            && directory.IsServer(IPAddress.Parse("fe80::1"), "Класс 2") == true
            && directory.IsServer(IPAddress.Parse("fe80::a%17")) == false
            && directory.IsServer(IPAddress.Parse("fe80::a")) == null
            && directory.IsServer(IPAddress.Parse("fe80::1%7")) == null, "link-local server detection verifies interface scope");
        links = [secondLink];
        interfaces = [other];
        Check(directory.IsServer(localA) == null && directory.IsServer(seat) == false && directory.IsServer(other) == true,
            "live interfaces checked independently of registration");
        var unavailable = new WorkstationDirectory(path, () => throw new SocketException());
        Check(unavailable.IsServer(other) == null && unavailable.IsServer(IPAddress.Loopback) == true,
            "unknown role denied on failed interface lookup");
        const string local = """
            {"schemaVersion":1,"rooms":[{"room":"A101","stations":[{"name":"PC01","local":true}]}]}
            """;
        File.WriteAllText(path, local);
        Check(Local().Name == "PC01" && directory.RemoteSeats().Count == 0 && Pc() == null &&
            JobOwner.ForStation(Local()).Id == "STATION:A101:PC01:MAIN", "local role keeps history, unavailable for browser grants");
        var mixed = example.Replace("\"dns\":\"offline.class.example\"", "\"local\":true");
        File.WriteAllText(path, mixed);
        Check(Local().Name == "PC03" && directory.RemoteSeats().Count == 3 &&
            directory.Resolve(false,"A101","PC03") == null, "local station excluded from remote choices");

        var browserOnly = example.Replace(",\"dns\":\"Pc01.Class.Example\"", "").Replace(",\"ip\":\"192.0.2.11\"", "");
        File.WriteAllText(path, browserOnly);
        Check(Pc()?.Lesson == "L01" && directory.RemoteSeats().Count == 4, "name-only workstation requires no address");
        var timestamp = File.GetLastWriteTimeUtc(path);
        File.WriteAllText(path + ".new", browserOnly.Replace("L01", "L02"));
        File.SetLastWriteTimeUtc(path + ".new", timestamp);
        File.Move(path + ".new", path, true);
        Check(Pc()?.Lesson == "L02", "same-size hot replacement changes the lesson");
        File.WriteAllText(path, "{");
        Denied("malformed update invalidates an existing assignment");
        File.WriteAllText(path, example);
        Check(Pc()?.Lesson == "L01", "restoring table restores correct assignment");
        using (var locked = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            Denied("unreadable table grants nothing");
        File.Delete(path);
        Denied("removed table grants nothing");

        var legacy = example.Replace("Pc01\"", "SERVER\"");
        File.WriteAllText(path, legacy);
        var implicitSeat = Local();
        var classroomOwner = JobOwner.ForStation(directory.Resolve(false, "A101", "SERVER")!);
        var implicitOwner = JobOwner.ForStation(implicitSeat);
        Check(implicitSeat is { Room:"A101", Name:"SERVER", Lesson:"L01", IsImplicitServer:true } &&
            classroomOwner.Id == "STATION:A101:SERVER:L01" && implicitOwner.Id != classroomOwner.Id &&
            implicitOwner.Context != classroomOwner.Context && File.ReadAllText(path) == legacy,
            "implicit server and same-name classroom PC keep distinct histories without rewriting the file");
        File.WriteAllText(path, legacy.Replace("L01", "L04"));
        Check(Local().Lesson == "L04" && JobOwner.ForStation(Local()).Context != implicitOwner.Context,
            "implicit server follows the lesson without retaining an earlier owner");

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
        Invalid(example.Replace("\"details\":\"Поле\"", "\"details\":45"), "non-text metadata");
        Invalid(new string(' ', 1_048_577), "oversize file");
    }
}
