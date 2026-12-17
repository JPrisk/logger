-- A closure and its snapshots commit as one write. A competing mutation must
-- either finish before the totals are computed or encounter a lock below.
-- An import can already contain snapshots from the previous application.
CREATE TRIGGER snapshot_month AFTER INSERT ON closed_months
BEGIN
  UPDATE entries SET
    closed_project = (SELECT name FROM projects WHERE tenant_id = NEW.tenant_id AND id = entries.project_id),
    closed_user = (SELECT name FROM users WHERE tenant_id = NEW.tenant_id AND id = entries.user_id),
    closed_email = (SELECT email FROM users WHERE tenant_id = NEW.tenant_id AND id = entries.user_id)
  WHERE tenant_id = NEW.tenant_id AND closed_project IS NULL
    AND work_date BETWEEN NEW.month || '-01' AND NEW.month || '-31';

  UPDATE comments SET
    closed_author = (SELECT name FROM users WHERE tenant_id = NEW.tenant_id AND id = comments.author_id)
  WHERE tenant_id = NEW.tenant_id AND closed_author IS NULL AND entry_id IN (
    SELECT id FROM entries WHERE tenant_id = NEW.tenant_id
      AND work_date BETWEEN NEW.month || '-01' AND NEW.month || '-31'
  );
END;

CREATE TRIGGER prevent_new_entry BEFORE INSERT ON entries
WHEN EXISTS (SELECT 1 FROM closed_months WHERE tenant_id = NEW.tenant_id AND month = substr(NEW.work_date, 1, 7))
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_entry_move BEFORE UPDATE OF work_date, tenant_id ON entries
WHEN EXISTS (SELECT 1 FROM closed_months WHERE tenant_id = NEW.tenant_id AND month = substr(NEW.work_date, 1, 7))
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_entry_edit BEFORE UPDATE ON entries
WHEN OLD.closed_project IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_entry_delete BEFORE DELETE ON entries
WHEN OLD.closed_project IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_new_comment BEFORE INSERT ON comments
WHEN EXISTS (SELECT 1 FROM entries e JOIN closed_months m
  ON m.tenant_id = e.tenant_id AND m.month = substr(e.work_date, 1, 7)
  WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entry_id)
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_comment_edit BEFORE UPDATE ON comments
WHEN OLD.closed_author IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_comment_delete BEFORE DELETE ON comments
WHEN OLD.closed_author IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_reopening BEFORE DELETE ON closed_months
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;

CREATE TRIGGER prevent_closure_edit BEFORE UPDATE ON closed_months
BEGIN
  SELECT RAISE(ABORT, 'month_closed');
END;
