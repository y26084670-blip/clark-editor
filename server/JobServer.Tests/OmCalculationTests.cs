using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Clark.JobServer;
using Microsoft.AspNetCore.Http.HttpResults;

internal static class OmCalculationTests
{
    private const string Run = "run-20261216-113012-1234abcd";
    private const string Folder = "outputOM/" + Run + "/";

    private static void Check(bool success, string test)
    {
        if (!success) throw new InvalidOperationException(test);
        Console.WriteLine("PASS OM: " + test);
    }

    public static async Task RunAsync(DirectoryInfo root)
    {
        var workspace = new JobWorkspace(Path.Combine(root.FullName, "om-delivery"));
        workspace.Initialize();
        var repository = new JobRepository(Path.Combine(workspace.Root, "queue.sqlite"));
        repository.Initialize();
        var owner = new JobOwner("station:A101:PC01:L01", "A101");

        (JobRecord Job, string Root) Start(string type = "modelica")
        {
            var job = workspace.NewJob(owner, Guid.NewGuid().ToString(), "Задание") with { CalculationType = type };
            workspace.Create(job);
            if (!repository.Enqueue(job) || repository.ClaimNext("2.01.07") is not { } running || running.Id != job.Id)
                throw new InvalidOperationException("The preceding job blocked the queue.");
            var directory = workspace.DirectoryFor(job);
            void Put(string name, string content)
            {
                string path = Path.Combine(directory, name);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                File.WriteAllText(path, content);
            }
            Put("input3XX/general.txt", """{"doubleFloat":true,"countTimeSteps":1}""");
            Put("output3XX/_summary_out.txt", "Решение получено");
            Put("calculation.log", "PRIVATE_PATH");
            Put("outputOM/latest.json", JsonSerializer.Serialize(new { schema = 1, directory = Run }));
            Put(Folder + "run.json", """{"schema":1,"task":"PRIVATE_PATH","complete":true,"server_exit":0,"client_exit":0,"grid":{"steps":1}}""");
            Put(Folder + "client-success.json", """{"schema":1,"complete":true,"endpoints":2}""");
            Put(Folder + "results.json", JsonSerializer.Serialize(new
            {
                schema = "clark-result-channels/1", complete = true, fieldRunId = Run,
                grid = new { steps = 1, dt = 0.1 }, channels = new[] { new { column = "current" } }, dataFile = "current.tsv"
            }));
            Put(Folder + "current.tsv", "step\ttime_s\tcurrent\n0\t0\t0\n1\t0.1\t1\n");
            Put(Folder + "iterations.tsv", "step\n1\n");
            Put(Folder + "dynamic-probes.tsv", "step\trequest\n1\t1\n");
            Put(Folder + "report.html", """<script type="application/json" id="payload">{"run":{"task":"PRIVATE_PATH"}}</script>""");
            foreach (string name in new[] { "session.bin", "tasks.txt", "ready.txt", "processes.log", "raw-result.mat", "extra.tsv" })
                Put(Folder + name, "PRIVATE_PATH");
            Put("outputOM/run-20261216-112211-1234abcd/results.json", "PRIVATE_PATH");
            return (running, directory);
        }

        async Task<DownloadManifest> Finish(JobRecord job, string expected, string scenario, int code = 0)
        {
            await JobCompletion.CompleteAsync(repository, workspace, job, code, false, "");
            var result = repository.Get(job.Owner, job.Id)!;
            var manifest = ResultDownload.Read(workspace.DirectoryFor(job), result);
            Check(result.Status == expected && result.CalculationType == job.CalculationType &&
                manifest.Status == expected && manifest.Files.Any(file => file.Path == "output3XX/_summary_out.txt") &&
                manifest.Files.Any(file => file.Path.StartsWith("outputOM/")) ==
                (expected == "COMPLETED" && job.CalculationType == "modelica"), scenario);
            return manifest;
        }

        var ready = Start();
        var delivery = await Finish(ready.Job, "COMPLETED", "Both processes completed the same field run");
        var expected = new HashSet<string>
        {
            "input3XX/general.txt", "output3XX/_summary_out.txt", "outputOM/latest.json", Folder + "run.json",
            Folder + "results.json", Folder + "client-success.json", Folder + "current.tsv", Folder + "report.html",
            Folder + "iterations.tsv", Folder + "dynamic-probes.tsv"
        };
        Check(expected.SetEquals(delivery.Files.Select(item => item.Path)), "Only the selected run and its public files are delivered");
        foreach (var file in delivery.Files)
        {
            var response = (FileStreamHttpResult)ResultDownload.Download(ready.Root, file);
            await using var stream = response.FileStream;
            using var buffer = new MemoryStream();
            await stream.CopyToAsync(buffer);
            var bytes = buffer.ToArray();
            if (bytes.Length != file.Size || Convert.ToHexStringLower(SHA256.HashData(bytes)) != file.Sha256 ||
                Encoding.UTF8.GetString(bytes).Contains("PRIVATE_PATH"))
                throw new InvalidOperationException("Invalid public OM copy: " + file.Path);
        }
        Check(File.ReadAllText(Path.Combine(ready.Root, Folder, "run.json")).Contains("PRIVATE_PATH"),
            "The public run and report omit server paths without altering the worker copy");
        await JobCompletion.CompleteAsync(repository, workspace, ready.Job, null, true, "restart");
        Check(delivery.Files.SequenceEqual(ResultDownload.Read(ready.Root, repository.Get(owner.Id, ready.Job.Id)!).Files),
            "Recovery preserves OM delivery checksums");

        var direct = Start("solver");
        await Finish(direct.Job, "COMPLETED", "A direct calculation never publishes OM results");
        var error = Start();
        await Finish(error.Job, "FAILED", "Nonzero launcher exit never publishes partial channels", 1);
        foreach (var (file, before, replacement) in new[]
        {
            ("outputOM/latest.json", Run, "../private"),
            (Folder + "run.json", "\"client_exit\":0", "\"client_exit\":1"),
            (Folder + "run.json", "\"server_exit\":0", "\"server_exit\":1"),
            (Folder + "client-success.json", "true", "false"),
            (Folder + "client-success.json", "\"endpoints\":2", "\"endpoints\":1"),
            (Folder + "results.json", Run, "another-run"),
            (Folder + "results.json", "current.tsv", "../other.tsv"),
            (Folder + "results.json", "current.tsv", "iterations.tsv"),
            (Folder + "results.json", "current.tsv", "dynamic-probes.tsv"),
            (Folder + "results.json", "current.tsv", "absent.tsv"),
            (Folder + "results.json", "true", "false"),
            (Folder + "results.json", "true", "{"),
            (Folder + "results.json", "true", "{}"),
            (Folder + "results.json", "true", "\"true\""),
            (Folder + "current.tsv", "", "")
        })
        {
            var broken = Start();
            string path = Path.Combine(broken.Root, file);
            File.WriteAllText(path, before.Length == 0 ? "" : File.ReadAllText(path).Replace(before, replacement));
            await Finish(broken.Job, "FAILED", $"Incomplete or inconsistent {file} ({replacement}) releases the queue");
        }
        Check(repository.Running().Count == 0 && !JobWorkspace.ValidFile(Folder + "session.bin") &&
            !JobWorkspace.ValidFile(Folder + "CON.tsv") && !JobWorkspace.ValidFile("outputOM/../run.json"),
            "Private files, devices and traversal are excluded");
    }
}
