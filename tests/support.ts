import { strict as assert } from "node:assert";
import type { Entry, Project, Role, Session, User } from "../src/shared/api.ts";
import { hashPassword } from "../src/shared/password.ts";
import type { localWorker } from "../scripts/local.ts";

export type Local = Awaited<ReturnType<typeof localWorker>>;
export const password = "this is a test password";
export const adminEmail = "admin@example.com";

export async function provision(server: Local, slug: string) {
  await server.db.prepare("INSERT INTO new_tenants VALUES (?, ?, ?, ?, ?)")
    .bind(slug, "Company", "Alex", adminEmail, hashPassword(password)).run();
}

export class Client {
  origin: string;
  token?: string;
  constructor(origin: string, token?: string) {
    this.origin = origin;
    this.token = token;
  }

  async request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}) {
    return fetch(this.origin + "/api" + path, {
      method,
      headers: {
        "content-type": "application/json",
        ...(this.token && { authorization: "Bearer " + this.token }),
        ...extra,
      },
      body: JSON.stringify(body),
    });
  }

  async call<T = unknown>(method: string, path: string, status: number, body?: unknown): Promise<T> {
    const response = await this.request(method, path, body);
    const text = await response.text();
    assert.equal(response.status, status, `${method} ${path} returned ${response.status}: ${text}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (status === 204) {
      assert.equal(text, "");
      return undefined as T;
    }
    if (status === 200 && path.startsWith("/export.csv")) {
      assert.match(response.headers.get("content-type") ?? "", /text\/csv/);
      return text as T;
    }
    assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    return JSON.parse(text) as T;
  }

  async login(tenant: string, email = adminEmail, secret = password) {
    const session = await this.call<Session>("POST", "/sessions", 201, { tenant, email, password: secret });
    assert.equal(session.tenant, tenant.toLowerCase());
    assert.equal("password" in session.user, false);
    assert.equal(session.token.length, 43);
    assert.ok(Date.parse(session.expires_at) > Date.now() + 29 * 86400000);
    return new Client(this.origin, session.token);
  }

  async user(name: string, role: Role = "staff") {
    const account = await this.call<User>("POST", "/users", 201,
      { name, role, email: name + "@example.com", password });
    assert.equal("password" in account, false);
    assert.equal(account.active, true);
    return account;
  }

  project(name: string) {
    return this.call<Project>("POST", "/projects", 201, { name });
  }

  log(project: Project, date: string, minutes: number, extra: object = {}) {
    return this.call<Entry>("POST", "/entries", 201, { project_id: project.id, date, minutes, ...extra });
  }
}
