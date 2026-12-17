import type { D1Database } from "@cloudflare/workers-types";
import type { Context, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ZodType } from "zod";
import type { Identity, Role, User } from "../shared/api.ts";

export type UserRow = Omit<User, "active"> & { active: number };
export interface Account extends UserRow {
  tenant_id: number;
  tenant: string;
}
export type Actor = Account & { digest: string };
export type Env = {
  Bindings: { DB: D1Database };
  Variables: { actor: Actor };
};
export type Ctx = Context<Env>;

export function publicUser({ id, name, role, email, active }: UserRow): User {
  return { id, name, role, email, active: !!active };
}

export function identity(account: Account): Identity {
  return { tenant: account.tenant, user: publicUser(account) };
}

export class Problem extends Error {
  status: ContentfulStatusCode;
  errors?: Record<string, string[]>;

  constructor(status: ContentfulStatusCode, message: string, errors?: Record<string, string[]>) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

export function missing(): never {
  throw new Problem(404, "Record not found.");
}

export function id(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(+value) || +value < 1) missing();
  return +value;
}

export async function input<T>(c: Ctx, schema: ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new Problem(422, "Provide a valid JSON object.");
  }
  const result = schema.safeParse(body);
  if (!result.success) {
    const errors: Record<string, string[]> = {};
    for (const { path, message } of result.error.issues) {
      const field = String(path[0] ?? "body");
      (errors[field] ??= []).push(message);
    }
    throw new Problem(422, "The given data was invalid.", errors);
  }
  return result.data;
}

export function allow(...roles: Role[]): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (!roles.includes(c.var.actor.role)) throw new Problem(403, "Your role does not allow this action.");
    await next();
  };
}

// Each write reads the current session in the same statement as the change.
// Revocation, demotion or expiry while a request is in flight invalidates it.
export function asActor(c: Ctx, sql: string, ...args: (number | string | null)[]) {
  return c.env.DB.prepare(`WITH actor AS (SELECT * FROM live_sessions WHERE digest = ?) ${sql}`)
    .bind(c.var.actor.digest, ...args);
}

export async function requireRow<T>(c: Ctx, row: T | null | undefined): Promise<T> {
  if (row != null) return row;
  if (!await asActor(c, "SELECT 1 FROM actor").first()) {
    throw new Problem(401, "Session changed. Please sign in again.");
  }
  missing();
}

const databaseErrors: [string, ContentfulStatusCode, string][] = [
  ["month_closed", 409, "This month is closed. Its entries and comments are locked."],
  ["last_admin", 409, "A tenant must have an active admin."],
  ["ineligible_member", 422, "Only active staff and admins can be assigned."],
  ["UNIQUE constraint failed: closed_months.", 409, "This month is already closed."],
  ["UNIQUE constraint failed: projects.", 409, "A project with this name already exists."],
  ["UNIQUE constraint failed: users.", 409, "That email is already in use in this tenant."],
  ["FOREIGN KEY constraint failed", 404, "Record not found."],
];

export function handleError(error: Error, c: Ctx) {
  if (error instanceof Problem) {
    return c.json({ message: error.message, errors: error.errors }, error.status);
  }
  if (error instanceof HTTPException) return c.json({ message: error.message }, error.status);
  for (const [key, status, message] of databaseErrors) {
    if (error.message.includes(key)) return c.json({ message }, status);
  }
  console.error("Unhandled Timelog error", error.name, error.message);
  return c.json({ message: "Internal server error." }, 500);
}
