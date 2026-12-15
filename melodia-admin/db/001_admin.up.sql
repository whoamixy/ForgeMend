-- Additive only: creates new admin_* tables, changes no existing table.
BEGIN;
CREATE TABLE admin_users (id text PRIMARY KEY, name text NOT NULL, role text NOT NULL CHECK (role IN ('Owner','Admin','Support','Viewer')), version int NOT NULL DEFAULT 1);
CREATE TABLE admin_sessions (id text PRIMARY KEY, admin_id text NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE, csrf text NOT NULL, ip text, expires_at timestamptz NOT NULL);
CREATE TABLE admin_config (key text PRIMARY KEY, type text NOT NULL CHECK (type IN ('boolean','number','string','json')), default_value jsonb NOT NULL, value jsonb NOT NULL, description text NOT NULL DEFAULT '', scope text NOT NULL CHECK (scope IN ('bot','app','both')), version int NOT NULL DEFAULT 1);
CREATE TABLE admin_content (id text PRIMARY KEY, kind text NOT NULL CHECK (kind IN ('text','buttons','emoji','quality')), label text NOT NULL, draft jsonb NOT NULL, published jsonb NOT NULL, history jsonb NOT NULL DEFAULT '[]', version int NOT NULL DEFAULT 1);
CREATE TABLE admin_broadcasts (id uuid PRIMARY KEY, seq bigint NOT NULL UNIQUE, payload jsonb NOT NULL, audience text NOT NULL, status text NOT NULL, schedule_at timestamptz, sent int NOT NULL DEFAULT 0, failed int NOT NULL DEFAULT 0, blocked int NOT NULL DEFAULT 0);
CREATE INDEX admin_broadcasts_due ON admin_broadcasts (status, schedule_at);
CREATE TABLE admin_deliveries (broadcast_id uuid NOT NULL REFERENCES admin_broadcasts(id) ON DELETE CASCADE, user_id text NOT NULL, state text NOT NULL DEFAULT 'claimed', PRIMARY KEY (broadcast_id, user_id));
CREATE TABLE admin_releases (id uuid PRIMARY KEY, seq bigint NOT NULL UNIQUE, name text NOT NULL, author text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL, files jsonb NOT NULL);
CREATE TABLE admin_idempotency (key text PRIMARY KEY, fingerprint text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE admin_audit (seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, at timestamptz NOT NULL DEFAULT now(), who text NOT NULL, ip text, action text NOT NULL, target text NOT NULL, before jsonb, after jsonb);
CREATE FUNCTION admin_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit log is append-only'; END $$;
CREATE TRIGGER admin_audit_no_change BEFORE UPDATE OR DELETE ON admin_audit FOR EACH ROW EXECUTE FUNCTION admin_audit_immutable();
CREATE TRIGGER admin_audit_no_truncate BEFORE TRUNCATE ON admin_audit FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_immutable();
COMMIT;
