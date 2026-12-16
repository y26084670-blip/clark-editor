CREATE TABLE IF NOT EXISTS jobs (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    owner TEXT NOT NULL,
    group_code TEXT NOT NULL,
    client_id TEXT NOT NULL,
    name TEXT NOT NULL,
    relative_path TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('QUEUED','RUNNING','COMPLETED','FAILED','TERMINATED')),
    submitted_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    exit_code INTEGER,
    message TEXT,
    solver_version TEXT,
    received_at TEXT,
    calculation_type TEXT NOT NULL DEFAULT 'solver' CHECK (calculation_type IN ('solver','modelica')),
    UNIQUE (owner, client_id)
);

CREATE INDEX IF NOT EXISTS jobs_by_owner ON jobs (owner, sequence DESC);
CREATE INDEX IF NOT EXISTS jobs_pending ON jobs (sequence) WHERE status = 'QUEUED';
CREATE UNIQUE INDEX IF NOT EXISTS jobs_one_running ON jobs (status) WHERE status = 'RUNNING';

CREATE TABLE IF NOT EXISTS worker (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    heartbeat_ms INTEGER NOT NULL
);
