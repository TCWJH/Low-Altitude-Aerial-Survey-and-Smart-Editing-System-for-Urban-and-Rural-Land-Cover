SELECT pg_advisory_xact_lock(76132707);

CREATE TABLE IF NOT EXISTS land_change_cases (
    id                        uuid PRIMARY KEY,
    title                     varchar(100) NOT NULL CHECK (btrim(title) <> ''),
    baseline_task_id          uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    comparison_task_id        uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    baseline_version          integer NOT NULL CHECK (baseline_version > 0),
    comparison_version        integer NOT NULL CHECK (comparison_version > 0),
    baseline_scope_revision   integer NOT NULL CHECK (baseline_scope_revision >= 0),
    comparison_scope_revision integer NOT NULL CHECK (comparison_scope_revision >= 0),
    min_area_m2               double precision NOT NULL CHECK (min_area_m2 BETWEEN 1 AND 1000000),
    snapshot                  jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
    created_by                uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at                timestamptz NOT NULL DEFAULT now(),
    CHECK (baseline_task_id <> comparison_task_id)
);

CREATE INDEX IF NOT EXISTS idx_land_change_cases_created ON land_change_cases(created_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_land_change_cases_baseline ON land_change_cases(baseline_task_id);
CREATE INDEX IF NOT EXISTS idx_land_change_cases_comparison ON land_change_cases(comparison_task_id);
