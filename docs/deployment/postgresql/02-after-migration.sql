\set ON_ERROR_STOP on

BEGIN;

SET LOCAL ROLE app_migration;

GRANT USAGE ON SCHEMA admin, "user", audit, idempotency, pgboss TO app_runtime;
GRANT USAGE ON SCHEMA admin, "user", audit TO app_replica;

GRANT SELECT, INSERT, UPDATE ON admin.admin, "user"."user" TO app_runtime;
GRANT SELECT, INSERT ON admin.email_change_notification, "user".email_change_notification TO app_runtime;
GRANT SELECT, INSERT ON idempotency.idempotency TO app_runtime;
GRANT UPDATE (replay_result_id) ON idempotency.idempotency TO app_runtime;

-- The primary also serves audit reads when the replica URL is absent.
GRANT SELECT, INSERT ON audit.audit TO app_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA audit GRANT SELECT, INSERT ON TABLES TO app_runtime;

-- Admin's activation projection evaluates password IS NOT NULL.
GRANT SELECT (id, email, name, avatar_key, permissions, is_banned, deleted_at, password)
    ON admin.admin TO app_replica;
GRANT SELECT (id, email, name, avatar_key, permissions, is_banned, deleted_at)
    ON "user"."user" TO app_replica;
GRANT SELECT ON audit.audit TO app_replica;

-- Application queues share job_common. pg-boss also uses the parent for dependency resolution.
GRANT SELECT, INSERT, UPDATE, DELETE ON pgboss.job, pgboss.job_common TO app_runtime;
GRANT SELECT, DELETE ON pgboss.job_dependency TO app_runtime;
GRANT UPDATE (parent_name, parent_id) ON pgboss.job_dependency TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON pgboss.instance TO app_runtime;
GRANT SELECT ON pgboss.version, pgboss.queue TO app_runtime;
GRANT UPDATE (flow_on, monitor_backoff_on, reindex_on) ON pgboss.version TO app_runtime;
GRANT UPDATE (
    active_count, blocked_count, completed_delta, created_delta, deferred_count,
    delta_on, delta_seconds, failed_count, failed_delta, maintain_on, monitor_claim_on,
    monitor_on, queued_count, ready_count, ready_history, ready_oldest_seconds,
    retained_count, retained_on, run_bins, singletons_active, total_count, wait_bins
) ON pgboss.queue TO app_runtime;

REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA pgboss FROM PUBLIC;
GRANT EXECUTE ON FUNCTION pgboss.job_now() TO app_runtime;

COMMIT;
