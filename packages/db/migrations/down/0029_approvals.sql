ALTER TABLE call_events DROP COLUMN IF EXISTS approval;
DROP TABLE IF EXISTS approval_requests;
DROP TYPE IF EXISTS approval_status;
