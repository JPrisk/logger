import { createHash, randomBytes } from "node:crypto";
import { compareSync } from "bcryptjs";
import type { MiddlewareHandler } from "hono";
import { checkPassword, hashPassword } from "../shared/password.ts";
import { loginForm } from "../shared/validation.ts";
import {
  identity, input, Problem, type Account, type Actor, type Ctx, type Env,
} from "./http.ts";

function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export const authenticate: MiddlewareHandler<Env> = async (c, next) => {
  const token = c.req.header("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
  const actor = token && await c.env.DB.prepare("SELECT * FROM live_sessions WHERE digest = ?")
    .bind(digest(token)).first<Actor>();
  if (!actor) throw new Problem(401, "Unauthenticated.");
  c.set("actor", actor);
  await next();
};

// D1 provides a shared window across isolates and regions. Never store the
// address or account identifier in the counters.
async function throttle(c: Ctx, key: string, limit: number) {
  const row = await c.env.DB.prepare(`
    INSERT INTO login_attempts (key, attempts, reset_at) VALUES (?, 1, unixepoch() + 60)
    ON CONFLICT(key) DO UPDATE SET
      attempts = CASE WHEN reset_at <= unixepoch() THEN 1 ELSE attempts + 1 END,
      reset_at = CASE WHEN reset_at <= unixepoch() THEN unixepoch() + 60 ELSE reset_at END
    RETURNING attempts, reset_at - unixepoch() AS retry`)
    .bind(key).first<{ attempts: number; retry: number }>();
  if (!row || row.attempts > limit) {
    c.header("Retry-After", String(row?.retry ?? 60));
    throw new Problem(429, "Too many login attempts. Try again later.");
  }
}

export async function login(c: Ctx) {
  const db = c.env.DB;
  const ip = c.req.header("CF-Connecting-IP") ?? "local";
  await throttle(c, digest(ip), 60);
  const { tenant, email, password } = await input(c, loginForm);
  const key = digest(JSON.stringify([tenant, email, ip]));
  await throttle(c, key, 5);

  const account = await db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.active, u.password, u.tenant_id, t.slug AS tenant
    FROM users u JOIN tenants t ON t.id = u.tenant_id
    WHERE t.slug = ? AND u.email = ? AND u.active`)
    .bind(tenant, email).first<Account & { password: string }>();
  const legacy = account && /^\$2[aby]\$/.test(account.password);
  const valid = legacy ? compareSync(password, account.password) : checkPassword(password, account?.password);
  if (!valid || !account) {
    throw new Problem(401, "Invalid tenant, email or password.");
  }

  const token = randomBytes(32).toString("base64url");
  const expires = Math.floor(Date.now() / 1000) + 30 * 86400;
  // The password or role may have changed while the hash was being checked.
  const stored = legacy ? hashPassword(password) : account.password;
  const statements = [
    db.prepare("DELETE FROM tokens WHERE tenant_id = ? AND user_id = ? AND expires_at <= unixepoch()")
      .bind(account.tenant_id, account.id),
    db.prepare("DELETE FROM login_attempts WHERE key = ? OR reset_at <= unixepoch()").bind(key),
  ];
  // Upgrade an imported bcrypt hash only after successful authentication.
  if (legacy) {
    statements.push(db.prepare(`UPDATE users SET password = ?
      WHERE tenant_id = ? AND id = ? AND active AND email = ? AND role = ? AND password = ?`)
      .bind(stored, account.tenant_id, account.id, account.email, account.role, account.password));
  }
  statements.push(db.prepare(`INSERT INTO tokens (digest, expires_at, tenant_id, user_id)
    SELECT ?, ?, tenant_id, id FROM users
    WHERE tenant_id = ? AND id = ? AND active AND email = ? AND role = ? AND password = ?
    RETURNING user_id`).bind(digest(token), expires, account.tenant_id, account.id,
    account.email, account.role, stored));
  const results = await db.batch(statements);
  if (!results.at(-1)?.results.length) throw new Problem(401, "Account changed. Sign in again.");
  return c.json({ ...identity(account), token, expires_at: new Date(expires * 1000).toISOString() }, 201);
}

export async function logout(c: Ctx) {
  await c.env.DB.prepare("DELETE FROM tokens WHERE digest = ?").bind(c.var.actor.digest).run();
  return c.body(null, 204);
}
