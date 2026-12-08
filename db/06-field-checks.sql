SELECT pg_advisory_xact_lock(76132706);

CREATE TABLE IF NOT EXISTS field_checks (
    id           uuid PRIMARY KEY,
    task_id      uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    task_version integer NOT NULL CHECK (task_version >= 0),
    point        geometry(Point, 4326) NOT NULL,
    title        varchar(100) NOT NULL,
    category     varchar(16) NOT NULL CHECK (category IN ('land_change','farmland','water','built_up','other')),
    priority     varchar(8) NOT NULL CHECK (priority IN ('normal','high')),
    detail       varchar(1000) NOT NULL,
    status       varchar(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','dismissed')),
    conclusion   varchar(1000),
    revision     integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
    updated_by   uuid REFERENCES users(id) ON DELETE SET NULL,
    updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_field_checks_task ON field_checks(task_id, status);

CREATE TABLE IF NOT EXISTS field_check_events (
    check_id     uuid NOT NULL REFERENCES field_checks(id) ON DELETE CASCADE,
    revision     integer NOT NULL,
    status       varchar(12) NOT NULL,
    conclusion   varchar(1000),
    changed_by   uuid REFERENCES users(id) ON DELETE SET NULL,
    changed_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (check_id, revision)
);
