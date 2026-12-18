-- A tenant is always part of a foreign key to tenant-owned data.
CREATE TABLE tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
) STRICT;

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'reporting', 'staff')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  password TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, email)
) STRICT;

-- The operator can bootstrap both records atomically with a single D1 statement.
CREATE VIEW new_tenants (slug, name, admin, email, password) AS
  SELECT NULL, NULL, NULL, NULL, NULL WHERE 0;

CREATE TRIGGER provision_tenant INSTEAD OF INSERT ON new_tenants
BEGIN
  INSERT INTO tenants (slug, name) VALUES (NEW.slug, NEW.name);
  INSERT INTO users (tenant_id, name, email, role, password)
    VALUES (last_insert_rowid(), NEW.admin, NEW.email, 'admin', NEW.password);
END;

CREATE TABLE tokens (
  digest TEXT PRIMARY KEY,
  tenant_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX tokens_user ON tokens(tenant_id, user_id, expires_at);

CREATE VIEW live_sessions AS
  SELECT k.digest, u.id, u.tenant_id, t.slug AS tenant, u.name, u.email, u.role, u.active
  FROM tokens k JOIN users u ON u.tenant_id = k.tenant_id AND u.id = k.user_id
  JOIN tenants t ON t.id = u.tenant_id
  WHERE k.expires_at > unixepoch() AND u.active;

CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
) STRICT;
CREATE INDEX attempts_expiry ON login_attempts(reset_at);

CREATE TABLE projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  name TEXT NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
) STRICT;

CREATE TABLE assignments (
  tenant_id INTEGER NOT NULL,
  project_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, project_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id)
) STRICT;
CREATE INDEX assignments_user ON assignments(tenant_id, user_id);

CREATE TRIGGER last_admin BEFORE UPDATE OF active, role ON users
WHEN OLD.active AND OLD.role = 'admin' AND (NOT NEW.active OR NEW.role != 'admin')
  AND NOT EXISTS (
    SELECT 1 FROM users WHERE tenant_id = OLD.tenant_id AND id != OLD.id
      AND role = 'admin' AND active
  )
BEGIN
  SELECT RAISE(ABORT, 'last_admin');
END;

CREATE TRIGGER revoke_sessions AFTER UPDATE ON users
WHEN NOT NEW.active OR OLD.role != NEW.role OR OLD.email != NEW.email OR OLD.password != NEW.password
BEGIN
  DELETE FROM tokens WHERE tenant_id = OLD.tenant_id AND user_id = OLD.id;
  DELETE FROM assignments WHERE tenant_id = OLD.tenant_id AND user_id = OLD.id
    AND (NOT NEW.active OR NEW.role = 'reporting');
END;

CREATE TRIGGER eligible_member BEFORE INSERT ON assignments
WHEN EXISTS (SELECT 1 FROM users WHERE tenant_id = NEW.tenant_id AND id = NEW.user_id
  AND (NOT active OR role = 'reporting'))
BEGIN
  SELECT RAISE(ABORT, 'ineligible_member');
END;

CREATE TABLE entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  project_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  work_date TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  description TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_project TEXT,
  closed_user TEXT,
  closed_email TEXT,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES users(tenant_id, id)
) STRICT;
CREATE INDEX entries_date ON entries(tenant_id, work_date, id);
CREATE INDEX entries_user ON entries(tenant_id, user_id, work_date);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  entry_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_author TEXT,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES entries(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, author_id) REFERENCES users(tenant_id, id)
) STRICT;
CREATE INDEX comments_entry ON comments(tenant_id, entry_id, id);

CREATE TABLE closed_months (
  tenant_id INTEGER NOT NULL,
  month TEXT NOT NULL,
  closed_by_id INTEGER NOT NULL,
  closed_by TEXT NOT NULL,
  closed_at TEXT NOT NULL,
  entries INTEGER NOT NULL,
  minutes INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, month),
  FOREIGN KEY (tenant_id, closed_by_id) REFERENCES users(tenant_id, id)
) STRICT;
