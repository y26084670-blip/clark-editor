using System.Security.Cryptography;
using System.Text;
using Microsoft.Data.Sqlite;

namespace Clark.JobServer;

// Id is displayed on both screens for comparison. It is unrelated to the browser credential.
public sealed record BrowserBinding(string Id, string State, string Browser, DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt, string? Room, string? Name);

public sealed class RegistrationStore
{
    private readonly string connectionString;
    private readonly TimeProvider clock;
    private const long PendingMs = 15 * 60 * 1000;
    private const long RegisteredMs = 365L * 24 * 60 * 60 * 1000;
    private const string Fields = "id, state, browser, created_ms, expires_ms, room, name";

    public RegistrationStore(string path, TimeProvider? clock = null)
    {
        this.clock = clock ?? TimeProvider.System;
        connectionString = new SqliteConnectionStringBuilder
        {
            DataSource = Path.GetFullPath(path),
            Mode = SqliteOpenMode.ReadWriteCreate,
            Pooling = false,
            DefaultTimeout = 5
        }.ToString();
        using var db = Open();
        using var command = db.CreateCommand();
        command.CommandText = """
            CREATE TABLE IF NOT EXISTS registrations (
                id TEXT PRIMARY KEY NOT NULL,
                token_hash BLOB UNIQUE NOT NULL,
                state TEXT NOT NULL CHECK(state IN ('pending','registered','revoked')),
                browser TEXT NOT NULL,
                created_ms INTEGER NOT NULL,
                expires_ms INTEGER NOT NULL,
                source_hash BLOB,
                room TEXT,
                name TEXT,
                CHECK ((state = 'registered') = (room IS NOT NULL AND name IS NOT NULL))
            );
            CREATE INDEX IF NOT EXISTS registrations_expiry ON registrations(expires_ms);
            CREATE INDEX IF NOT EXISTS registrations_pending ON registrations(source_hash, expires_ms)
                WHERE state='pending';
            """;
        command.ExecuteNonQuery();
    }

    private SqliteConnection Open()
    {
        var db = new SqliteConnection(connectionString);
        try { db.Open(); return db; }
        catch { db.Dispose(); throw; }
    }

    private long Now => clock.GetUtcNow().ToUnixTimeMilliseconds();

    private static byte[]? TokenHash(string? token) =>
        token is { Length: 64 } && token.All(char.IsAsciiHexDigitUpper)
            ? SHA256.HashData(Convert.FromHexString(token)) : null;

    private static BrowserBinding Read(SqliteDataReader row, long now)
    {
        long expires = row.GetInt64(4);
        var state = row.GetString(1);
        if (state != "revoked" && expires <= now) state = "expired";
        return new(row.GetString(0), state, row.GetString(2),
            DateTimeOffset.FromUnixTimeMilliseconds(row.GetInt64(3)),
            DateTimeOffset.FromUnixTimeMilliseconds(expires),
            state == "registered" ? row.GetString(5) : null,
            state == "registered" ? row.GetString(6) : null);
    }

    private static BrowserBinding? Lookup(SqliteConnection db, SqliteTransaction? tx, byte[] hash, long now)
    {
        using var command = db.CreateCommand();
        command.Transaction = tx;
        command.CommandText = $"SELECT {Fields} FROM registrations WHERE token_hash=$hash";
        command.Parameters.AddWithValue("$hash", hash);
        using var rows = command.ExecuteReader();
        return rows.Read() ? Read(rows, now) : null;
    }

    public BrowserBinding? Find(string? token)
    {
        if (TokenHash(token) is not { } hash) return null;
        using var db = Open();
        return Lookup(db, null, hash, Now);
    }

    // The API generates a new token for every unknown or inactive cookie. Never accept a
    // browser-provided value as the credential of a new request.
    public BrowserBinding? Request(string? token, string browser, string clientAddress)
    {
        if (TokenHash(token) is not { } hash || browser.Length is < 1 or > 64) return null;
        using var db = Open();
        // Reserve the writer before checking capacity and token uniqueness.
        using var tx = db.BeginTransaction(deferred: false);
        long now = Now;
        if (Lookup(db, tx, hash, now) is { } existing)
            return existing.State is "pending" or "registered" ? existing : null;

        using var command = db.CreateCommand();
        command.Transaction = tx;
        // Keep short-lived tombstones so a polling browser can explain a rejection or expiry.
        command.CommandText = "DELETE FROM registrations WHERE expires_ms <= $cutoff";
        command.Parameters.AddWithValue("$cutoff", now - PendingMs);
        command.ExecuteNonQuery();

        // Addresses are used only to limit pending requests, never to identify an owner.
        command.CommandText = """
            INSERT INTO registrations (id, token_hash, state, browser, created_ms, expires_ms, source_hash)
            SELECT $id, $hash, 'pending', $browser, $now, $expires, $source
            WHERE (SELECT count(*) FROM registrations WHERE state='pending' AND expires_ms>$now) < 1024
              AND (SELECT count(*) FROM registrations
                   WHERE state='pending' AND expires_ms>$now AND source_hash=$source) < 8
            """;
        var id = Convert.ToHexString(RandomNumberGenerator.GetBytes(8));
        command.Parameters.AddWithValue("$id", id);
        command.Parameters.AddWithValue("$hash", hash);
        command.Parameters.AddWithValue("$browser", browser);
        command.Parameters.AddWithValue("$now", now);
        command.Parameters.AddWithValue("$expires", now + PendingMs);
        command.Parameters.AddWithValue("$source", SHA256.HashData(Encoding.UTF8.GetBytes(clientAddress)));
        var inserted = command.ExecuteNonQuery() == 1;
        tx.Commit();
        return inserted ? new(id, "pending", browser, DateTimeOffset.FromUnixTimeMilliseconds(now),
            DateTimeOffset.FromUnixTimeMilliseconds(now + PendingMs), null, null) : null;
    }

    public IReadOnlyList<BrowserBinding> List()
    {
        using var db = Open();
        using var command = db.CreateCommand();
        command.CommandText = $"""
            SELECT {Fields} FROM registrations WHERE state<>'revoked' AND expires_ms>$now
            ORDER BY state, created_ms, id
            """;
        long now = Now;
        command.Parameters.AddWithValue("$now", now);
        using var rows = command.ExecuteReader();
        var result = new List<BrowserBinding>();
        while (rows.Read()) result.Add(Read(rows, now));
        return result;
    }

    // Bind only the room and seat. Their lesson and authorization are checked against
    // the live directory on every request, including requests from an already open tab.
    public bool Approve(string id, string room, string name)
    {
        using var db = Open();
        using var command = db.CreateCommand();
        command.CommandText = """
            UPDATE registrations
            SET state='registered', room=$room, name=$name, source_hash=NULL, expires_ms=created_ms+$duration
            WHERE id=$id AND state='pending' AND expires_ms>$now
            """;
        command.Parameters.AddWithValue("$id", id);
        command.Parameters.AddWithValue("$room", room);
        command.Parameters.AddWithValue("$name", name);
        command.Parameters.AddWithValue("$duration", RegisteredMs);
        command.Parameters.AddWithValue("$now", Now);
        return command.ExecuteNonQuery() == 1;
    }

    public bool Revoke(string id, string state)
    {
        if (state is not ("pending" or "registered")) return false;
        using var db = Open();
        using var command = db.CreateCommand();
        command.CommandText = """
            UPDATE registrations SET state='revoked', room=NULL, name=NULL, source_hash=NULL, expires_ms=$now
            WHERE id=$id AND state=$state AND expires_ms>$now
            """;
        command.Parameters.AddWithValue("$id", id);
        command.Parameters.AddWithValue("$state", state);
        command.Parameters.AddWithValue("$now", Now);
        return command.ExecuteNonQuery() == 1;
    }
}
