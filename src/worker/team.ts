import type { Project } from "../shared/api.ts";
import { hashPassword } from "../shared/password.ts";
import { editUser, newUser, projectForm } from "../shared/validation.ts";
import { asActor, id, input, missing, publicUser, requireRow, type Ctx, type UserRow } from "./http.ts";

const userColumns = "id, name, email, role, active";

export async function users(c: Ctx) {
  const rows = await asActor(c, `SELECT ${userColumns} FROM users
    WHERE tenant_id = (SELECT tenant_id FROM actor) ORDER BY name, id`).all<UserRow>();
  return c.json(rows.results.map(publicUser));
}

export async function createUser(c: Ctx) {
  const { name, email, role, password } = await input(c, newUser);
  const row = await asActor(c, `INSERT INTO users (tenant_id, name, email, role, password)
    SELECT tenant_id, ?, ?, ?, ? FROM actor RETURNING ${userColumns}`,
    name, email, role, hashPassword(password)).first<UserRow>();
  return c.json(publicUser(await requireRow(c, row)), 201);
}

export async function updateUser(c: Ctx) {
  const target = id(c.req.param("id"));
  const f = await input(c, editUser);
  const row = await asActor(c, `UPDATE users SET
      name = coalesce(?, name), email = coalesce(?, email), role = coalesce(?, role),
      active = coalesce(?, active), password = coalesce(?, password)
    WHERE tenant_id = (SELECT tenant_id FROM actor) AND id = ? RETURNING ${userColumns}`,
    f.name ?? null, f.email ?? null, f.role ?? null, f.active === undefined ? null : Number(f.active),
    f.password ? hashPassword(f.password) : null, target).first<UserRow>();
  return c.json(publicUser(await requireRow(c, row)));
}

export async function projects(c: Ctx) {
  const { results } = await asActor(c, `SELECT p.id, p.name FROM projects p
    JOIN actor a ON a.tenant_id = p.tenant_id
    WHERE a.role != 'staff' OR EXISTS (SELECT 1 FROM assignments x
      WHERE x.tenant_id = a.tenant_id AND x.project_id = p.id AND x.user_id = a.id)
    ORDER BY p.name, p.id`).all<Project>();
  return c.json(results);
}

export async function createProject(c: Ctx) {
  const { name } = await input(c, projectForm);
  const row = await asActor(c, `INSERT INTO projects (tenant_id, name)
    SELECT tenant_id, ? FROM actor RETURNING id, name`, name).first<Project>();
  return c.json(await requireRow(c, row), 201);
}

export async function updateProject(c: Ctx) {
  const project = id(c.req.param("id"));
  const { name } = await input(c, projectForm);
  const row = await asActor(c, `UPDATE projects SET name = ?
    WHERE tenant_id = (SELECT tenant_id FROM actor) AND id = ? RETURNING id, name`,
    name, project).first<Project>();
  return c.json(await requireRow(c, row));
}

export async function members(c: Ctx) {
  const project = id(c.req.param("id"));
  const [found, rows] = await c.env.DB.batch<UserRow>([
    asActor(c, "SELECT 1 FROM projects WHERE tenant_id = (SELECT tenant_id FROM actor) AND id = ?", project),
    asActor(c, `SELECT u.id, u.name, u.email, u.role, u.active FROM assignments x
      JOIN users u ON u.tenant_id = x.tenant_id AND u.id = x.user_id
      WHERE x.tenant_id = (SELECT tenant_id FROM actor) AND x.project_id = ? ORDER BY u.name, u.id`, project),
  ]);
  if (!found?.results.length) missing();
  return c.json(rows!.results.map(publicUser));
}

export async function membership(c: Ctx) {
  const project = id(c.req.param("id"));
  const user = id(c.req.param("user"));
  // Check both records even for idempotent requests such as removing a
  // non-existent assignment. A foreign tenant's IDs must still give a 404.
  const lookup = asActor(c, `SELECT p.id FROM actor a
    JOIN projects p ON p.tenant_id = a.tenant_id AND p.id = ?
    JOIN users u ON u.tenant_id = a.tenant_id AND u.id = ?`, project, user);
  const change = c.req.method === "PUT"
    ? asActor(c, `INSERT OR IGNORE INTO assignments (tenant_id, project_id, user_id)
        SELECT a.tenant_id, p.id, u.id FROM actor a
        JOIN projects p ON p.tenant_id = a.tenant_id AND p.id = ?
        JOIN users u ON u.tenant_id = a.tenant_id AND u.id = ?`, project, user)
    : asActor(c, `DELETE FROM assignments
        WHERE tenant_id = (SELECT tenant_id FROM actor) AND project_id = ? AND user_id = ?`, project, user);
  const [result] = await c.env.DB.batch([lookup, change]);
  await requireRow(c, result?.results[0]);
  return c.body(null, 204);
}
