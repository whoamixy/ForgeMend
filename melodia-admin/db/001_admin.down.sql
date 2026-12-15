-- Drops only what the up migration created. Back up first: this deletes admin data and the audit log.
BEGIN;
DROP TABLE admin_audit, admin_idempotency, admin_releases, admin_deliveries, admin_broadcasts, admin_content, admin_config, admin_sessions, admin_users;
DROP FUNCTION admin_audit_immutable();
COMMIT;
