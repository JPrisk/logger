import type { Comment, Entry } from "../shared/api.ts";
import type { DateRange } from "../shared/period.ts";
import { commentForm, editEntry, newEntry } from "../shared/validation.ts";
import { asActor, id, input, Problem, requireRow, type Ctx } from "./http.ts";

// Use this predicate for every read and mutation, including comments. Staff
// lose access to their own past work when an assignment is removed.
const assigned = (project: string) => `EXISTS (
  SELECT 1 FROM assignments x WHERE x.tenant_id = a.tenant_id
    AND x.project_id = ${project} AND x.user_id = a.id)`;
const visible = `(a.role != 'staff' OR (e.user_id = a.id AND ${assigned("e.project_id")}))`;
const visibleFrom = `FROM entries e JOIN actor a ON a.tenant_id = e.tenant_id`;

export interface Filters {
  id?: number;
  user_id?: number;
  project_id?: number;
  range?: DateRange;
}

type JoinedRow = Omit<Entry, "closed" | "comments"> & {
  closed: number;
  comment_id: number | null;
  author_id: number;
  author: string;
  body: string;
  comment_created: string;
  comment_updated: string;
};

const pageSize = 256;

// Keyset pagination bounds D1 result sizes. Group joined rows even across a
// page boundary so each entry contributes minutes exactly once.
export async function* entries(c: Ctx, filters: Filters): AsyncGenerator<Entry> {
  const where = [visible];
  const args: (number | string)[] = [];
  for (const column of ["id", "user_id", "project_id"] as const) {
    const value = filters[column];
    if (value !== undefined) {
      where.push(`e.${column} = ?`);
      args.push(value);
    }
  }
  if (filters.range) {
    where.push("e.work_date BETWEEN ? AND ?");
    args.push(filters.range.from, filters.range.to);
  }
  const query = `SELECT e.id, e.work_date AS date, e.project_id, e.user_id, e.minutes,
      e.description, e.created_at, e.updated_at, e.closed_project IS NOT NULL AS closed,
      coalesce(e.closed_project, p.name) AS project, coalesce(e.closed_user, u.name) AS user,
      coalesce(e.closed_email, u.email) AS email, n.id AS comment_id, n.author_id,
      coalesce(n.closed_author, w.name) AS author, n.body,
      n.created_at AS comment_created, n.updated_at AS comment_updated
    ${visibleFrom}
    JOIN projects p ON p.tenant_id = e.tenant_id AND p.id = e.project_id
    JOIN users u ON u.tenant_id = e.tenant_id AND u.id = e.user_id
    LEFT JOIN comments n ON n.tenant_id = e.tenant_id AND n.entry_id = e.id
    LEFT JOIN users w ON w.tenant_id = n.tenant_id AND w.id = n.author_id
    WHERE ${where.join(" AND ")}`;

  let current: Entry | undefined;
  let cursor: (number | string)[] = [];
  for (;;) {
    const after = cursor.length ? "AND (e.work_date, e.id, coalesce(n.id, 0)) > (?, ?, ?)" : "";
    const page = await asActor(c, `${query} ${after}
      ORDER BY e.work_date, e.id, n.id LIMIT ${pageSize}`, ...args, ...cursor).all<JoinedRow>();
    for (const row of page.results) {
      const { closed, comment_id, author_id, author, body, comment_created, comment_updated, ...entry } = row;
      if (current?.id !== entry.id) {
        if (current) yield current;
        current = { ...entry, closed: !!closed };
      }
      if (comment_id !== null) {
        (current.comments ??= []).push({
          id: comment_id, entry_id: entry.id, author_id, author, text: body,
          created_at: comment_created, updated_at: comment_updated,
        });
      }
    }
    if (page.results.length < pageSize) break;
    const last = page.results.at(-1)!;
    cursor = [last.date, last.id, last.comment_id ?? 0];
  }
  if (current) yield current;
}

async function findEntry(c: Ctx, entry: number) {
  for await (const row of entries(c, { id: entry })) return row;
  return requireRow<Entry>(c, undefined);
}

export async function showEntry(c: Ctx) {
  return c.json(await findEntry(c, id(c.req.param("id"))));
}

function checkOwner(c: Ctx, owner: number | undefined) {
  if (c.var.actor.role === "staff" && owner !== undefined && owner !== c.var.actor.id) {
    throw new Problem(403, "Staff can only log their own time.");
  }
}

export async function createEntry(c: Ctx) {
  const f = await input(c, newEntry);
  checkOwner(c, f.user_id);
  const now = new Date().toISOString();
  const statements = [
    asActor(c, `INSERT INTO entries
      (tenant_id, project_id, user_id, work_date, minutes, description, created_at, updated_at)
      SELECT a.tenant_id, p.id, u.id, ?, ?, ?, ?, ? FROM actor a
      JOIN projects p ON p.tenant_id = a.tenant_id AND p.id = ?
      JOIN users u ON u.tenant_id = a.tenant_id AND u.id = coalesce(?, a.id)
      WHERE u.active AND u.role != 'reporting'
        AND (a.role = 'admin' OR (u.id = a.id AND ${assigned("p.id")}))
      RETURNING id`, f.date, f.minutes, f.description ?? "", now, now, f.project_id, f.user_id ?? null),
  ];
  // changes() guards against a SELECT that matched no eligible owner/project.
  // Both statements run on the same SQLite connection in a single D1 batch.
  if (f.comment) {
    statements.push(c.env.DB.prepare(`INSERT INTO comments
      (tenant_id, entry_id, author_id, body, created_at, updated_at)
      SELECT ?, last_insert_rowid(), ?, ?, ?, ? WHERE changes() = 1`)
      .bind(c.var.actor.tenant_id, c.var.actor.id, f.comment, now, now));
  }
  const [result] = await c.env.DB.batch<{ id: number }>(statements);
  const row = await requireRow(c, result?.results[0]);
  return c.json(await findEntry(c, row.id), 201);
}

export async function updateEntry(c: Ctx) {
  const entry = id(c.req.param("id"));
  const f = await input(c, editEntry);
  checkOwner(c, f.user_id);
  // Only a new owner needs to be active. An admin may still correct old work
  // for disabled users. Omitted fields retain their values at write time.
  const owner = f.user_id ?? null;
  const project = f.project_id ?? null;
  const row = await asActor(c, `UPDATE entries AS e SET
      project_id = coalesce(?, project_id), user_id = coalesce(?, user_id),
      work_date = coalesce(?, work_date), minutes = coalesce(?, minutes),
      description = coalesce(?, description), updated_at = ?
    WHERE e.id = ? AND EXISTS (SELECT 1 FROM actor a
      WHERE a.tenant_id = e.tenant_id AND ${visible}
        AND (a.role = 'admin' OR ? IS NULL OR ${assigned("?")})
        AND (? IS NULL OR e.user_id = ? OR EXISTS (SELECT 1 FROM users u
          WHERE u.tenant_id = a.tenant_id AND u.id = ? AND u.active AND u.role != 'reporting')))
    RETURNING id`, project, owner, f.date ?? null, f.minutes ?? null, f.description ?? null,
    new Date().toISOString(), entry, project, project, owner, owner, owner).first();
  await requireRow(c, row);
  return c.json(await findEntry(c, entry));
}

export async function deleteEntry(c: Ctx) {
  const row = await asActor(c, `DELETE FROM entries
    WHERE tenant_id = (SELECT tenant_id FROM actor) AND id = ? RETURNING id`,
    id(c.req.param("id"))).first();
  await requireRow(c, row);
  return c.body(null, 204);
}

const commentColumns = `id, entry_id, author_id, body AS text, created_at, updated_at,
  (SELECT name FROM users WHERE tenant_id = comments.tenant_id AND id = comments.author_id) AS author`;

export async function createComment(c: Ctx) {
  const entry = id(c.req.param("id"));
  const { text } = await input(c, commentForm);
  const now = new Date().toISOString();
  const row = await asActor(c, `INSERT INTO comments
      (tenant_id, entry_id, author_id, body, created_at, updated_at)
    SELECT a.tenant_id, e.id, a.id, ?, ?, ? ${visibleFrom}
    WHERE e.id = ? AND ${visible} RETURNING ${commentColumns}`,
    text, now, now, entry).first<Comment>();
  return c.json(await requireRow(c, row), 201);
}

export async function updateComment(c: Ctx) {
  const comment = id(c.req.param("id"));
  const { text } = await input(c, commentForm);
  const accessible = `id = ? AND entry_id IN (SELECT e.id ${visibleFrom}
    WHERE e.id = comments.entry_id AND e.tenant_id = comments.tenant_id AND ${visible})`;
  const row = await asActor(c, `UPDATE comments SET body = ?, updated_at = ?
    WHERE ${accessible} AND (author_id = (SELECT id FROM actor) OR (SELECT role FROM actor) = 'admin')
    RETURNING ${commentColumns}`, text, new Date().toISOString(), comment).first<Comment>();
  if (!row && await asActor(c, `SELECT 1 FROM comments WHERE ${accessible}`, comment).first()) {
    throw new Problem(403, "You cannot change this comment.");
  }
  return c.json(await requireRow(c, row));
}

export async function deleteComment(c: Ctx) {
  const row = await asActor(c, `DELETE FROM comments
    WHERE tenant_id = (SELECT tenant_id FROM actor) AND id = ? RETURNING id`,
    id(c.req.param("id"))).first();
  await requireRow(c, row);
  return c.body(null, 204);
}
