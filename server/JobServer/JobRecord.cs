namespace Clark.JobServer;

public sealed record JobRecord(
    string Id,
    string Owner,
    string GroupCode,
    string ClientId,
    string Name,
    string RelativePath,
    string Status,
    DateTimeOffset SubmittedAt,
    DateTimeOffset? StartedAt,
    DateTimeOffset? FinishedAt,
    int? ExitCode,
    string? Message,
    string? SolverVersion,
    DateTimeOffset? ReceivedAt,
    string CalculationType = "solver");
