SELECT pg_advisory_xact_lock(76132708);

ALTER TABLE field_checks
    ADD COLUMN IF NOT EXISTS assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS due_date date;

ALTER TABLE field_check_events
    ADD COLUMN IF NOT EXISTS assignee_id uuid REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS due_date date;

CREATE INDEX IF NOT EXISTS idx_field_checks_assignee_due
    ON field_checks(assignee_id, status, due_date) WHERE assignee_id IS NOT NULL;
