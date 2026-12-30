-- Roles. The owner is set from the constant in backend/config, never from a request.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('OWNER','ADMIN','USER'));
ALTER TABLE users ADD COLUMN password_hash TEXT;
ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN failed_logins INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_until INTEGER NOT NULL DEFAULT 0;

CREATE TABLE projects_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL','APPROVED','REJECTED')),
  reject_reason TEXT,
  package_name TEXT NOT NULL DEFAULT '',
  version_name TEXT NOT NULL DEFAULT '1.0',
  version_code INTEGER NOT NULL DEFAULT 1 CHECK (version_code > 0),
  config TEXT NOT NULL DEFAULT '{}',
  icon_name TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO projects_new (id, owner_id, name, status, reject_reason, created_at, updated_at)
  SELECT id, owner_id, name, CASE status WHEN 'PENDING' THEN 'PENDING_APPROVAL' WHEN 'REJECTED' THEN 'REJECTED' ELSE 'APPROVED' END,
  reject_reason, created_at, created_at FROM projects;

ALTER TABLE uploaded_files RENAME TO uploads;
ALTER TABLE uploads ADD COLUMN detection TEXT NOT NULL DEFAULT '{}';
ALTER TABLE approvals ADD COLUMN config_sha256 TEXT;

CREATE TABLE builds_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requested_by INTEGER REFERENCES users(id),
  retry_of INTEGER,
  variant TEXT NOT NULL DEFAULT 'release' CHECK (variant IN ('debug','release')),
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','PREPARING','BUILDING','SIGNING','COMPLETED','FAILED','CANCELLED')),
  stage TEXT NOT NULL DEFAULT 'Waiting for a build worker',
  progress INTEGER NOT NULL DEFAULT 0,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  diagnosis TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT,
  finished_at TEXT
);
INSERT INTO builds_new (id, project_id, status, stage, progress, created_at, started_at, finished_at)
  SELECT id, project_id, CASE status WHEN 'SUCCESS' THEN 'COMPLETED' ELSE status END, stage,
  CASE status WHEN 'SUCCESS' THEN 100 ELSE 0 END, created_at, started_at, finished_at FROM builds;

CREATE TABLE apk_artifacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  build_id INTEGER NOT NULL UNIQUE REFERENCES builds(id) ON DELETE CASCADE,
  stored_name TEXT NOT NULL UNIQUE,
  size INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL,
  package_name TEXT,
  version_name TEXT,
  version_code INTEGER,
  min_sdk INTEGER,
  target_sdk INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO apk_artifacts (build_id, stored_name, sha256, created_at)
  SELECT id, apk_name, apk_sha256, COALESCE(finished_at, created_at) FROM builds WHERE apk_name IS NOT NULL AND apk_sha256 IS NOT NULL;
CREATE TABLE downloads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  artifact_id INTEGER NOT NULL REFERENCES apk_artifacts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

DROP TABLE builds;
ALTER TABLE builds_new RENAME TO builds;
DROP TABLE projects;
ALTER TABLE projects_new RENAME TO projects;

ALTER TABLE settings RENAME TO system_settings;

CREATE UNIQUE INDEX one_active_build ON builds(project_id) WHERE status IN ('QUEUED','PREPARING','BUILDING','SIGNING');
CREATE INDEX projects_owner ON projects(owner_id);
CREATE INDEX builds_project ON builds(project_id);
CREATE INDEX builds_status ON builds(status, id);
CREATE INDEX downloads_user ON downloads(user_id, id);
CREATE INDEX audit_actor ON audit_logs(actor_id, id);
CREATE INDEX sessions_user ON user_sessions(user_id);
