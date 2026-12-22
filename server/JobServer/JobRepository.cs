using Microsoft.Data.Sqlite;

namespace Clark.JobServer;

public sealed class JobRepository(string databasePath)
{
    private readonly string connectionString = new SqliteConnectionStringBuilder
    {
        DataSource = Path.GetFullPath(databasePath),
        Mode = SqliteOpenMode.ReadWriteCreate,
        Pooling = false,
        DefaultTimeout = 30
    }.ToString();

    // Independent of worker heartbeats, job owners and receipt status. Read the live WAL too.
    public static bool IsQueueIdle(string path)
    {
        var file = new FileInfo(path);
        if (!file.Exists || file.Length == 0 || (file.Attributes & FileAttributes.ReparsePoint) != 0)
            throw new InvalidDataException("Требуется существующий обычный файл базы очереди.");
        using var connection = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = file.FullName,
            Mode = SqliteOpenMode.ReadOnly,
            Pooling = false,
            DefaultTimeout = 5
        }.ToString());
        connection.Open();
        using var command = connection.CreateCommand();
        command.CommandText = "PRAGMA quick_check(1)";
        if (command.ExecuteScalar() is not "ok")
            throw new InvalidDataException("Нарушена целостность базы очереди.");

        // Check the schema used since JobServer 1.0 even when both tables are empty.
        command.CommandText = """
            SELECT sequence, id, owner, group_code, client_id, name, relative_path, status,
                   submitted_at, started_at, finished_at, exit_code, message, solver_version, received_at
            FROM jobs LIMIT 0;
            SELECT id, heartbeat_ms FROM worker LIMIT 0;
            """;
        command.ExecuteNonQuery();
        command.CommandText = """
            SELECT coalesce(max(CASE
                WHEN status IN ('COMPLETED', 'FAILED', 'TERMINATED') THEN 0
                WHEN status IN ('QUEUED', 'RUNNING') THEN 1
                ELSE 2 END), 0)
            FROM jobs
            """;
        return command.ExecuteScalar() switch
        {
            0L => true,
            1L => false,
            _ => throw new InvalidDataException("Обнаружено неизвестное состояние задания.")
        };
    }

    public void Initialize()
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(databasePath))!);
        using var schema = typeof(JobRepository).Assembly.GetManifestResourceStream("Database.sql")
            ?? throw new InvalidOperationException("В сборке отсутствует Database.sql.");
        using var source = new StreamReader(schema);
        using var connection = Open();
        using var command = connection.CreateCommand();
        command.CommandText = "PRAGMA journal_mode=WAL";
        if (!string.Equals(command.ExecuteScalar() as string, "wal", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Не удалось включить WAL для очереди.");
        using var transaction = connection.BeginTransaction();
        command.Transaction = transaction;
        command.CommandText = source.ReadToEnd();
        command.ExecuteNonQuery();
        // Both services initialize the queue. Check and upgrade under the same write
        // transaction so neither can observe an incomplete change to an older database.
        command.CommandText = "SELECT 1 FROM pragma_table_info('jobs') WHERE name='calculation_type'";
        if (command.ExecuteScalar() is null)
        {
            command.CommandText = """
                ALTER TABLE jobs ADD COLUMN calculation_type TEXT NOT NULL DEFAULT 'solver'
                CHECK (calculation_type IN ('solver','modelica'))
                """;
            command.ExecuteNonQuery();
        }
        transaction.Commit();
    }

    private SqliteConnection Open()
    {
        var connection = new SqliteConnection(connectionString);
        try
        {
            connection.Open();
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    // Один SQL-запрос меняет состояние целиком, даже если API и диспетчер работают в разных процессах.
    private T Execute<T>(string sql, Func<SqliteCommand, T> action, params (string Name, object? Value)[] args)
    {
        using var connection = Open();
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in args) command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return action(command);
    }

    private static bool Changed(SqliteCommand command) => command.ExecuteNonQuery() == 1;

    private static IReadOnlyList<JobRecord> Rows(SqliteCommand command)
    {
        using var reader = command.ExecuteReader();
        var jobs = new List<JobRecord>();
        while (reader.Read())
        {
            DateTimeOffset? Time(string column) => reader[column] is DBNull
                ? null : reader.GetDateTimeOffset(reader.GetOrdinal(column));
            jobs.Add(new JobRecord(
                (string)reader["id"], (string)reader["owner"], (string)reader["group_code"],
                (string)reader["client_id"], (string)reader["name"], (string)reader["relative_path"],
                (string)reader["status"], reader.GetDateTimeOffset(reader.GetOrdinal("submitted_at")),
                Time("started_at"), Time("finished_at"),
                reader["exit_code"] is DBNull ? null : reader.GetInt32(reader.GetOrdinal("exit_code")),
                reader["message"] as string, reader["solver_version"] as string, Time("received_at"),
                (string)reader["calculation_type"]));
        }
        return jobs;
    }

    public bool Enqueue(JobRecord job)
    {
        if (job.Status != "QUEUED") throw new ArgumentException("Ожидается новое задание QUEUED.", nameof(job));
        return Execute("""
            INSERT INTO jobs (id, owner, group_code, client_id, name, relative_path, status, submitted_at, calculation_type)
            VALUES ($id, $owner, $group, $client, $name, $path, 'QUEUED', $submitted, $type)
            ON CONFLICT (owner, client_id) DO NOTHING
            """, Changed, ("$id", job.Id), ("$owner", job.Owner), ("$group", job.GroupCode),
            ("$client", job.ClientId), ("$name", job.Name), ("$path", job.RelativePath),
            ("$submitted", job.SubmittedAt.ToUniversalTime()), ("$type", job.CalculationType));
    }

    public JobRecord? FindByClient(string owner, string clientId) =>
        Execute("SELECT * FROM jobs WHERE owner=$owner AND client_id=$client", Rows,
            ("$owner", owner), ("$client", clientId)).SingleOrDefault();

    public JobRecord? Get(string owner, string id) =>
        Execute("SELECT * FROM jobs WHERE owner=$owner AND id=$id", Rows,
            ("$owner", owner), ("$id", id)).SingleOrDefault();

    public IReadOnlyList<JobRecord> List(string owner, int limit = 100, int offset = 0)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(limit);
        ArgumentOutOfRangeException.ThrowIfNegative(offset);
        return Execute("SELECT * FROM jobs WHERE owner=$owner ORDER BY sequence DESC LIMIT $limit OFFSET $offset",
            Rows, ("$owner", owner), ("$limit", limit), ("$offset", offset));
    }

    // Порядок приёма определяет sequence, а не часы клиента или имя рабочего каталога.
    public JobRecord? ClaimNext(string solverVersion) =>
        Execute("""
            UPDATE jobs SET status='RUNNING', started_at=$now, solver_version=$version
            WHERE sequence = (SELECT sequence FROM jobs WHERE status='QUEUED' ORDER BY sequence LIMIT 1)
              AND NOT EXISTS (SELECT 1 FROM jobs WHERE status='RUNNING')
            RETURNING *
            """, Rows, ("$now", DateTimeOffset.UtcNow), ("$version", solverVersion)).SingleOrDefault();

    public IReadOnlyList<JobRecord> Running() =>
        Execute("SELECT * FROM jobs WHERE status='RUNNING'", Rows);

    // Administrator-only snapshot. Keep the current job visible even on a history page.
    internal (IReadOnlyList<JobRecord> Page, JobRecord? Running, int Queued) MonitorPage(int limit, int offset)
    {
        using var connection = Open();
        using var transaction = connection.BeginTransaction(deferred: true);
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = "SELECT * FROM jobs WHERE status='RUNNING'";
        var running = Rows(command).SingleOrDefault();
        command.CommandText = "SELECT count(*) FROM jobs WHERE status='QUEUED'";
        var queued = Convert.ToInt32(command.ExecuteScalar());
        command.CommandText = """
            SELECT * FROM jobs
            ORDER BY CASE status WHEN 'RUNNING' THEN 0 WHEN 'QUEUED' THEN 1 ELSE 2 END,
                     CASE WHEN status='QUEUED' THEN sequence END, sequence DESC
            LIMIT $limit OFFSET $offset
            """;
        command.Parameters.AddWithValue("$limit", limit);
        command.Parameters.AddWithValue("$offset", offset);
        return (Rows(command), running, queued);
    }

    internal JobRecord? FindForMonitor(string id) =>
        Execute("SELECT * FROM jobs WHERE id=$id", Rows, ("$id", id)).SingleOrDefault();

    internal bool DeleteFinished(string id) =>
        Execute("DELETE FROM jobs WHERE id=$id AND status IN ('COMPLETED','FAILED','TERMINATED')",
            Changed, ("$id", id));

    public bool Finish(string id, string status, int? exitCode, string message)
    {
        if (status is not ("COMPLETED" or "FAILED" or "TERMINATED")) return false;
        return Execute("""
            UPDATE jobs SET status=$status, finished_at=$now, exit_code=$code, message=$message
            WHERE id=$id AND status='RUNNING'
            """, Changed, ("$status", status), ("$now", DateTimeOffset.UtcNow), ("$code", exitCode),
            ("$message", message), ("$id", id));
    }

    public bool Receipt(string owner, string id) =>
        Execute("""
            UPDATE jobs SET received_at=coalesce(received_at, $now)
            WHERE owner=$owner AND id=$id AND status IN ('COMPLETED','FAILED','TERMINATED')
            """, Changed, ("$now", DateTimeOffset.UtcNow), ("$owner", owner), ("$id", id));

    public int? QueuePosition(string id) =>
        Execute<int?>("SELECT count(*) FROM jobs WHERE status='QUEUED' AND sequence <= (SELECT sequence FROM jobs WHERE id=$id)",
            command => Convert.ToInt32(command.ExecuteScalar()), ("$id", id));

    public int ReadyCount(string owner) =>
        Execute("SELECT count(*) FROM jobs WHERE owner=$owner AND received_at IS NULL AND status IN ('COMPLETED','FAILED','TERMINATED')",
            command => Convert.ToInt32(command.ExecuteScalar()), ("$owner", owner));

    public void Heartbeat() =>
        Execute("""
            INSERT INTO worker (id, heartbeat_ms) VALUES (1, $now)
            ON CONFLICT (id) DO UPDATE SET heartbeat_ms=excluded.heartbeat_ms
            """, Changed, ("$now", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));

    public bool IsWorkerOnline() =>
        Execute("SELECT heartbeat_ms FROM worker WHERE id=1", command =>
            command.ExecuteScalar() is long last && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - last is >= 0 and <= 45_000);
}
