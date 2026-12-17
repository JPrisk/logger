import { strict as assert } from "node:assert";
import { after, before, test } from "node:test";
import { hashSync } from "bcryptjs";
import { parse } from "csv-parse/sync";
import { localWorker } from "../scripts/local.ts";
import type { Comment, Entry, Identity, Month, Project, User } from "../src/shared/api.ts";
import { adminEmail, Client, password, provision, type Local } from "./support.ts";

let server: Local;
let publicApi: Client;

before(async () => {
  server = await localWorker();
  publicApi = new Client(server.origin);
});
after(async () => server?.close());

async function tenant(slug: string) {
  await provision(server, slug);
  return publicApi.login(slug);
}

test("health is public, every protected resource requires a live session", async () => {
  assert.equal((await fetch(server.origin + "/up")).status, 200);
  for (const [method, paths] of Object.entries({
    GET: ["/me", "/users", "/projects", "/projects/1/members", "/entries", "/entries/1",
      "/closed-months", "/export.csv?month=2026-12"],
    POST: ["/users", "/projects", "/entries", "/entries/1/comments"],
    PATCH: ["/users/1", "/projects/1", "/entries/1", "/comments/1"],
    PUT: ["/projects/1/members/1", "/closed-months/2026-12"],
    DELETE: ["/sessions/current", "/projects/1/members/1", "/entries/1", "/comments/1"],
  })) {
    for (const path of paths) await publicApi.call(method, path, 401);
  }
  await new Client(server.origin, "invalid").call("GET", "/users", 401);
});

test("login hides credentials, scopes logout to one token and respects expiry", async () => {
  const admin = await tenant("north");
  const me = await admin.call<Identity>("GET", "/me", 200);
  assert.deepEqual(me, {
    tenant: "north",
    user: { id: me.user.id, email: adminEmail, active: true, name: "Alex", role: "admin" },
  });
  for (const override of [{ password: "wrong" }, { tenant: "missing" }, { email: "absent@example.com" }]) {
    await publicApi.call("POST", "/sessions", 401, { tenant: "north", email: adminEmail, password, ...override });
  }
  const other = await publicApi.login("NORTH", adminEmail.toUpperCase());
  assert.notEqual(admin.token, other.token);
  assert.equal(await server.db.prepare("SELECT 1 FROM tokens WHERE digest = ?").bind(admin.token).first(), null);
  assert.equal(await server.db.prepare("SELECT 1 FROM users WHERE password = ?").bind(password).first(), null);
  await admin.call("DELETE", "/sessions/current", 204);
  await admin.call("GET", "/me", 401);
  await other.call("GET", "/me", 200);
  await server.db.prepare("UPDATE tokens SET expires_at = 0 WHERE user_id = ?").bind(me.user.id).run();
  await other.call("GET", "/me", 401);
});

test("an imported Go bcrypt hash upgrades only after the right password is supplied", async () => {
  const legacy = hashSync(password, 4).replace("$2b$", "$2y$");
  await server.db.prepare("INSERT INTO new_tenants VALUES ('imported', 'Company', 'Alex', ?, ?)")
    .bind(adminEmail, legacy).run();
  const stored = () => server.db.prepare(`SELECT u.password FROM users u
    JOIN tenants t ON t.id = u.tenant_id WHERE t.slug = 'imported'`).first<string>("password");
  await publicApi.call("POST", "/sessions", 401, { tenant: "imported", email: adminEmail, password: "wrong" });
  assert.equal(await stored(), legacy);
  const client = await publicApi.login("imported");
  assert.match((await stored())!, /^scrypt\$/);
  await client.call("GET", "/me", 200);
  await publicApi.login("imported");
});

test("staff can change only their assigned work and their own comments", async () => {
  const admin = await tenant("studio");
  const build = await admin.project("Build");
  const review = await admin.project("Review");
  const sam = await admin.user("Sam");
  const sky = await admin.user("Sky");
  const staff = await publicApi.login("studio", sam.email);
  const peer = await publicApi.login("studio", sky.email);
  const member = `/projects/${build.id}/members/${sam.id}`;
  await admin.call("PUT", member, 204);
  await admin.call("PUT", member, 204);
  await admin.call("PUT", `/projects/${build.id}/members/${sky.id}`, 204);
  assert.deepEqual(await staff.call("GET", "/projects", 200), [build]);
  await staff.call("GET", `/projects/${build.id}/members`, 403);
  await staff.call("PUT", member, 403);
  await staff.call("POST", "/projects", 403, { name: "No" });
  const data = { date: "2026-02-28", minutes: 90, project_id: build.id, comment: "First" };
  await staff.call("POST", "/entries", 404, { ...data, project_id: review.id });
  await staff.call("POST", "/entries", 403, { ...data, user_id: sky.id });
  const entry = await staff.log(build, data.date, 90, { description: "Work", comment: "First" });
  assert.equal(entry.user_id, sam.id);
  assert.equal(entry.project, build.name);
  assert.equal(entry.closed, false);
  assert.equal(entry.comments?.[0]?.text, "First");
  const path = "/entries/" + entry.id;
  await staff.call("POST", "/entries", 404, { ...data, project_id: review.id });
  assert.deepEqual(await admin.call("GET", path, 200), entry);
  await peer.call("GET", path, 404);
  assert.deepEqual(await peer.call("GET", "/entries", 200), []);
  await peer.call("PATCH", path, 404, { minutes: 1 });
  await peer.call("POST", path + "/comments", 404, { text: "No" });
  await peer.call("PATCH", "/comments/" + entry.comments![0]!.id, 404, { text: "No" });
  await staff.call("PATCH", path, 403, { user_id: sky.id });
  await staff.call("PATCH", path, 404, { project_id: review.id });
  await staff.call("DELETE", path, 403);
  const edited = await staff.call<Entry>("PATCH", path, 200,
    { minutes: 45, description: "", date: "2026-03-01" });
  assert.equal(edited.minutes, 45);
  assert.equal(edited.description, "");
  assert.equal(edited.date, "2026-03-01");
  assert.equal(edited.user_id, sam.id);
  const note = await staff.call<Comment>("POST", path + "/comments", 201, { text: "Ready" });
  assert.equal(note.author, sam.name);
  const comment = "/comments/" + note.id;
  assert.equal((await staff.call<Comment>("PATCH", comment, 200, { text: "Done" })).text, "Done");
  const manager = await admin.call<Comment>("POST", path + "/comments", 201, { text: "Manager" });
  await staff.call("PATCH", "/comments/" + manager.id, 403, { text: "No" });
  await admin.call("PATCH", comment, 200, { text: "Confirmed" });
  await admin.call("DELETE", "/comments/" + manager.id, 204);
  await admin.call("DELETE", member, 204);
  await staff.call("GET", path, 404);
  await staff.call("PATCH", path, 404, { minutes: 100 });
  await staff.call("PATCH", comment, 404, { text: "No" });
  const changed = await admin.call<Entry>("PATCH", path, 200, { user_id: sky.id, minutes: 100 });
  assert.deepEqual(changed.comments?.map(n => n.text), ["First", "Confirmed"]);
  await peer.call("GET", path, 200);
  await admin.call("DELETE", path, 204);
  await admin.call("GET", path, 404);
  await admin.call("DELETE", comment, 404);
});

test("tenant membership comes from the session and all references are tenant scoped", async () => {
  const a = await tenant("oak");
  const b = await tenant("elm");
  const first = await a.project("Alpha");
  const second = await b.project("Beta");
  const sam = await a.user("Sam");
  const sky = await b.user("Sam");
  const tenantID = await server.db.prepare("SELECT id FROM tenants WHERE slug = 'oak'").first<number>("id");
  await assert.rejects(server.db.prepare("INSERT INTO assignments VALUES (?, ?, ?)")
    .bind(tenantID, first.id, sky.id).run(), /FOREIGN KEY/);
  await a.call("PUT", `/projects/${second.id}/members/${sam.id}`, 404);
  await a.call("PUT", `/projects/${first.id}/members/${sky.id}`, 404);
  await a.call("DELETE", `/projects/${first.id}/members/${sky.id}`, 404);
  await a.call("GET", `/projects/${second.id}/members`, 404);
  await a.call("PATCH", "/projects/" + second.id, 404, { name: "No" });
  await a.call("PATCH", "/users/" + sky.id, 404, { name: "No" });
  const data = { date: "2026-06-01", minutes: 15 };
  await a.call("POST", "/entries", 404, { ...data, project_id: first.id, user_id: sky.id });
  await a.call("POST", "/entries", 404, { ...data, project_id: second.id, user_id: sam.id });
  const e = await b.log(second, data.date, 60, { comment: "Confidential" });
  const path = "/entries/" + e.id;
  const comment = "/comments/" + e.comments![0]!.id;
  assert.deepEqual(await a.call("GET", "/entries", 200), []);
  assert.deepEqual(await a.call("GET", "/projects", 200), [first]);
  assert.doesNotMatch(await a.call("GET", "/export.csv?month=2026-06", 200), /Beta|Confidential/);
  await a.call("GET", path, 404);
  await a.call("PATCH", path, 404, { minutes: 15 });
  await a.call("DELETE", path, 404);
  await a.call("POST", path + "/comments", 404, { text: "No" });
  await a.call("PATCH", comment, 404, { text: "No" });
  await a.call("DELETE", comment, 404);
  const fake = await b.request("POST", "/projects", { name: "Private", tenant_id: tenantID }, { "X-Tenant": "oak" });
  assert.equal(fake.status, 201);
  const project = await fake.json() as Project;
  const logged = await b.log(project, data.date, 22, { tenant_id: tenantID, closed: true });
  assert.equal(logged.closed, false);
  assert.deepEqual(await a.call("GET", "/projects", 200), [first]);
  assert.deepEqual(await a.call("GET", "/entries", 200), []);
  await a.call("PUT", "/closed-months/2026-06", 201);
  assert.deepEqual(await b.call("GET", "/closed-months", 200), []);
  await b.call("PATCH", path, 200, { minutes: 2 });
  await b.log(second, data.date, 10);
});

test("account edits revoke sessions, protect the last admin and preserve historical work", async () => {
  const admin = await tenant("accounts");
  const me = await admin.call<Identity>("GET", "/me", 200);
  const self = "/users/" + me.user.id;
  await admin.call("PATCH", self, 409, { active: false });
  await admin.call("PATCH", self, 409, { role: "staff" });
  await admin.call("PATCH", self, 422, {});
  const invalid = await admin.call<{ errors: object }>("POST", "/users", 422,
    { name: "Bad", role: "owner", email: "bad", password: "x" });
  assert.deepEqual(Object.keys(invalid.errors).sort(), ["email", "password", "role"]);
  const u = await admin.user("Casey");
  await admin.call("POST", "/users", 409,
    { name: "C", email: u.email.toUpperCase(), role: "staff", password });
  const staff = await publicApi.login("accounts", u.email);
  const p = await admin.project("Initial");
  const q = await admin.project("Corrected");
  await admin.call("PUT", `/projects/${p.id}/members/${u.id}`, 204);
  const work = await staff.log(p, "2026-02-28", 10);
  await staff.call("GET", "/users", 403);
  await staff.call("POST", "/users", 403, {});
  const account = "/users/" + u.id;
  await admin.call("PATCH", account, 200, { name: "Casey Jones" });
  await staff.call("GET", "/me", 200);
  await admin.call("PATCH", account, 200, { active: false });
  await staff.call("GET", "/me", 401);
  assert.deepEqual(await admin.call("GET", `/projects/${p.id}/members`, 200), []);
  await admin.call("PUT", `/projects/${p.id}/members/${u.id}`, 422);
  const old = await admin.call<Entry>("PATCH", "/entries/" + work.id, 200, { project_id: q.id });
  assert.equal(old.project, q.name);
  await admin.call("POST", "/entries", 404,
    { project_id: p.id, user_id: u.id, date: "2026-02-27", minutes: 10 });
  await publicApi.call("POST", "/sessions", 401, { tenant: "accounts", email: u.email, password });
  await admin.call("PATCH", account, 422, { active: true, password: "short" });
  const secret = "   reset password   ";
  await admin.call("PATCH", account, 200, { active: true, password: secret });
  await publicApi.call("POST", "/sessions", 401, { tenant: "accounts", email: u.email, password });
  const renewed = await publicApi.login("accounts", u.email, secret);
  assert.deepEqual(await renewed.call("GET", "/projects", 200), []);
  await renewed.call("GET", "/entries/" + work.id, 404);
  await admin.call("PATCH", account, 200, { password });
  await renewed.call("GET", "/me", 401);
  const next = await publicApi.login("accounts", u.email);
  await admin.call("PUT", `/projects/${p.id}/members/${u.id}`, 204);
  await admin.call("PATCH", account, 200, { role: "reporting" });
  await next.call("GET", "/me", 401);
  assert.deepEqual(await admin.call("GET", `/projects/${p.id}/members`, 200), []);
  const reporter = await publicApi.login("accounts", u.email);
  assert.equal((await reporter.call<User[]>("GET", "/users", 200)).length, 2);
  await admin.call("PATCH", account, 200, { email: "new@example.com" });
  await reporter.call("GET", "/me", 401);
  await admin.call("PATCH", self, 200, { email: "renamed@example.com" });
  await admin.call("GET", "/me", 401);
});

test("reporters are read-only and staff cannot export or close months", async () => {
  const admin = await tenant("readonly");
  const p = await admin.project("New project");
  const r = await admin.user("Rae", "reporting");
  const u = await admin.user("Tim");
  const member = `/projects/${p.id}/members/${u.id}`;
  await admin.call("PUT", `/projects/${p.id}/members/${r.id}`, 422);
  await admin.call("PUT", member, 204);
  const reporter = await publicApi.login("readonly", r.email);
  const staff = await publicApi.login("readonly", u.email);
  const e = await staff.log(p, "2026-03-11", 50, { comment: "Proof" });
  const path = "/entries/" + e.id;
  const comment = "/comments/" + e.comments![0]!.id;
  assert.deepEqual(await reporter.call("GET", "/projects", 200), [p]);
  assert.deepEqual(await reporter.call("GET", `/projects/${p.id}/members`, 200), [u]);
  assert.deepEqual(await reporter.call("GET", "/entries", 200), [e]);
  assert.deepEqual(await reporter.call("GET", path, 200), e);
  assert.match(await reporter.call("GET", "/export.csv?month=2026-03", 200), /Proof/);
  await reporter.call("GET", "/closed-months", 200);
  for (const [method, paths] of Object.entries({
    POST: ["/entries", path + "/comments", "/users", "/projects"],
    PATCH: [path, comment, "/users/" + u.id, "/projects/" + p.id],
    DELETE: [path, comment, member],
    PUT: [member, "/closed-months/2026-03"],
  })) {
    for (const url of paths) await reporter.call(method, url, 403);
  }
  await staff.call("GET", "/export.csv?month=2026-03", 403);
  await staff.call("PUT", "/closed-months/2026-03", 403);
});

test("invalid entries, malformed requests, and ambiguous report filters fail closed", async () => {
  const admin = await tenant("validation");
  const p = await admin.project("Support");
  const base = { project_id: p.id, date: "2026-01-01", minutes: 1 };
  for (const invalid of [
    { date: "2026-02-29" }, { date: "0000-01-01" }, { minutes: 0 }, { minutes: 1441 },
    { minutes: 1.5 }, { minutes: -1 }, { minutes: "60" }, { project_id: undefined }, { user_id: -10 },
    { description: "🐙".repeat(2001) }, { comment: "x".repeat(4001) },
  ]) {
    await admin.call("POST", "/entries", 422, { ...base, ...invalid });
  }
  const e = await admin.log(p, "2024-02-29", 1440, { description: "Full day" });
  for (const patch of [{}, { minutes: 0 }, { minutes: null }, { date: "2026-03-32" },
    { tenant_id: 2 }, { date: "" }, { project_id: 0 }, { user_id: null }]) {
    await admin.call("PATCH", "/entries/" + e.id, 422, patch);
  }
  const cleared = await admin.call<Entry>("PATCH", "/entries/" + e.id, 200, { description: null });
  assert.equal(cleared.description, "");
  await admin.call("POST", `/entries/${e.id}/comments`, 422, { text: "  " });
  await admin.call("GET", "/entries/0", 404);
  await admin.call("POST", "/projects", 409, { name: p.name });
  await admin.call("POST", "/projects", 422, { name: "  " });
  await admin.call("POST", "/projects", 422, { name: "a\u001bb" });
  await admin.call("POST", "/projects", 422, []);
  await admin.call("POST", "/projects", 413, { name: "a".repeat(65536) });
  await admin.call("GET", "/export.csv", 422);
  for (const q of [
    "from=2024-02-01", "to=2024-02-01", "from=2024-02-28&to=2024-01-01", "week=2024-02-30",
    "month=2024-13", "month=2024-02&week=2024-02-02", "month=2024-01&month=2024-02",
    "month=2024-03&user_id=-1", "month=2024-02&typo=1", "month=", "project_id=1.5",
  ]) {
    await admin.call("GET", "/export.csv?" + q, 422);
    await admin.call("GET", "/entries?" + q, 422);
  }
});

test("inclusive reporting periods, formula protection, hours, multiline text and author data", async () => {
  const admin = await tenant("csv");
  const p = await admin.project('=Budget, "Q1"');
  for (const date of ["2024-02-25", "2024-02-26", "2024-03-03", "2024-03-04"]) {
    await admin.log(p, date, 10);
  }
  const e = await admin.log(p, "2024-02-29", 75, { description: '+a, "b"\nLine two', comment: "First, comment" });
  await admin.call("POST", `/entries/${e.id}/comments`, 201, { text: "Another\nline" });
  for (const [query, days] of Object.entries({
    "week=2024-02-29": ["2024-02-26", "2024-02-29", "2024-03-03"],
    "month=2024-02": ["2024-02-25", "2024-02-26", "2024-02-29"],
    "from=2024-02-29&to=2024-03-03": ["2024-02-29", "2024-03-03"],
    "from=2024-02-29&to=2024-02-29": ["2024-02-29"],
    "month=2025-01": [],
    "month=2024-02&user_id=987654321": [],
    [`month=2024-03&project_id=${p.id}&user_id=${e.user_id}`]: ["2024-03-03", "2024-03-04"],
  })) {
    const sheet = await admin.call<string>("GET", "/export.csv?" + query, 200);
    const rows: string[][] = parse(sheet);
    assert.equal(rows.shift()?.length, 14);
    assert.deepEqual(rows.map(row => row[1]), days);
    for (const row of rows) {
      if (row[1] !== "2024-02-29") continue;
      assert.equal(row[3], "'" + p.name);
      assert.equal(row[7], "75");
      assert.equal(row[8], "1.25");
      assert.equal(row[9], "'" + e.description);
      const comments: Comment[] = JSON.parse(row[10]!);
      assert.deepEqual(comments.map(n => n.text), ["First, comment", "Another\nline"]);
      assert.equal(comments[1]!.author, e.user);
    }
  }
});

test("closing an empty or populated month locks both directions and preserves reports", async () => {
  const admin = await tenant("history");
  const p = await admin.project("Original");
  const u = await admin.user("Chris");
  await admin.call("PUT", `/projects/${p.id}/members/${u.id}`, 204);
  const staff = await publicApi.login("history", u.email);
  const e = await staff.log(p, "2026-01-31", 90, { comment: "Keep" });
  const open = await staff.log(p, "2026-02-01", 30);
  const path = "/entries/" + e.id;
  const note = "/comments/" + e.comments![0]!.id;
  await admin.call("PUT", "/closed-months/2026-99", 422);
  const m = await admin.call<Month>("PUT", "/closed-months/2026-01", 201);
  assert.deepEqual([m.month, m.entries, m.minutes], ["2026-01", 1, 90]);
  await admin.call("PUT", "/closed-months/2026-01", 409);
  assert.deepEqual(await admin.call("GET", "/closed-months", 200), [m]);
  const empty = await admin.call<Month>("PUT", "/closed-months/2026-03", 201);
  assert.deepEqual([empty.minutes, empty.entries], [0, 0]);
  for (const client of [admin, staff]) {
    for (const date of ["2026-01-01", "2026-03-31"]) {
      await client.call("POST", "/entries", 409, { date, minutes: 1, project_id: p.id });
    }
    await client.call("PATCH", path, 409, { date: "2026-02-01" });
    await client.call("PATCH", path, 409, { minutes: 100 });
    await client.call("PATCH", "/entries/" + open.id, 409, { date: "2026-01-05" });
    await client.call("POST", path + "/comments", 409, { text: "New" });
    await client.call("PATCH", note, 409, { text: "Changed" });
    await client.call("PATCH", "/entries/" + open.id, 200, { minutes: 75 });
  }
  await admin.call("DELETE", path, 409);
  await admin.call("DELETE", note, 409);
  const before = await admin.call<string>("GET", "/export.csv?month=2026-01", 200);
  await admin.call("PATCH", "/users/" + u.id, 200, { name: "New name", email: "new@example.com" });
  await admin.call("PATCH", "/projects/" + p.id, 200, { name: "Renamed" });
  const current = await admin.call<Entry>("GET", "/entries/" + open.id, 200);
  assert.deepEqual([current.project, current.user], ["Renamed", "New name"]);
  assert.equal(await admin.call("GET", "/export.csv?month=2026-01", 200), before);
  assert.match(before, /Keep/);
  assert.match(before, /Chris/);
  assert.match(before, /Original/);
});

test("concurrent log requests and competing closures agree on every minute", async () => {
  const admin = await tenant("concurrency");
  const p = await admin.project("Concurrency");
  await admin.log(p, "2026-12-01", 5);
  const attempts = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const close = i === 3 || i === 8;
    const res = close ? await admin.request("PUT", "/closed-months/2026-12") :
      await admin.request("POST", "/entries", { project_id: p.id, date: "2026-12-15", minutes: 10, comment: "Note" });
    const body = await res.json() as Month;
    assert.ok([201, 409].includes(res.status), JSON.stringify(body));
    return { close, ok: res.ok, body };
  }));
  const closures = attempts.filter(r => r.close && r.ok);
  const writes = attempts.filter(r => !r.close && r.ok);
  assert.equal(closures.length, 1);
  const closed = closures[0]!.body;
  const rows = await admin.call<Entry[]>("GET", "/entries?month=2026-12", 200);
  assert.equal(closed.entries, writes.length + 1);
  assert.equal(closed.minutes, writes.length * 10 + 5);
  assert.equal(rows.length, closed.entries);
  assert.ok(rows.every(row => row.closed));
  assert.ok(rows.slice(1).every(row => row.comments?.[0]?.text === "Note"));
});

test("streamed pages keep all comments and never duplicate minutes", async () => {
  const admin = await tenant("pages");
  const p = await admin.project("Long report");
  const e = await admin.log(p, "2024-01-01", 17);
  await server.db.prepare(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 300)
    INSERT INTO comments (tenant_id, entry_id, author_id, body, created_at, updated_at)
    SELECT e.tenant_id, e.id, e.user_id, 'Comment ' || i, e.created_at, e.updated_at
    FROM entries e CROSS JOIN n WHERE e.id = ?`).bind(e.id).run();
  await server.db.prepare(`
    WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 300)
    INSERT INTO entries (tenant_id, project_id, user_id, work_date, minutes, created_at, updated_at)
    SELECT e.tenant_id, e.project_id, e.user_id, e.work_date, 1, e.created_at, e.updated_at
    FROM entries e CROSS JOIN n WHERE e.id = ?`).bind(e.id).run();
  const rows = await admin.call<Entry[]>("GET", "/entries", 200);
  assert.equal(rows.length, 301);
  assert.equal(new Set(rows.map(r => r.id)).size, rows.length);
  assert.equal(rows[0]?.comments?.length, 300);
  assert.equal(rows[0]?.comments?.at(-1)?.text, "Comment 300");
  const csv: string[][] = parse(await admin.call<string>("GET", "/export.csv?month=2024-01", 200));
  assert.equal(csv.length, 302);
  assert.equal(csv.slice(1).reduce((minutes, r) => minutes + Number(r[7]), 0), 317);
  assert.equal(JSON.parse(csv[1]![10]!).length, 300);
});

test("login throttling is shared across requests and scoped to the account", async () => {
  for (let i = 0; i < 5; i++) {
    await publicApi.call("POST", "/sessions", 401, { tenant: "unknown", email: adminEmail, password });
  }
  const res = await publicApi.request("POST", "/sessions",
    { tenant: "UNKNOWN", email: adminEmail.toUpperCase(), password });
  assert.equal(res.status, 429);
  assert.ok(Number(res.headers.get("retry-after")) > 0);
  await res.body?.cancel();
  await publicApi.call("POST", "/sessions", 401, { tenant: "different", email: adminEmail, password });
});

test("concurrent admin demotions cannot leave a tenant without an administrator", async () => {
  const first = await tenant("two-admins");
  const secondUser = await first.user("Morgan", "admin");
  const second = await publicApi.login("two-admins", secondUser.email);
  const { user } = await first.call<Identity>("GET", "/me", 200);
  const responses = await Promise.all([
    first.request("PATCH", "/users/" + user.id, { role: "staff" }),
    second.request("PATCH", "/users/" + secondUser.id, { active: false }),
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  for (const response of responses) await response.body?.cancel();
  const current = responses[0].ok ? second : first;
  const revoked = responses[0].ok ? first : second;
  await revoked.call("GET", "/me", 401);
  const users = await current.call<User[]>("GET", "/users", 200);
  assert.equal(users.filter(u => u.active && u.role === "admin").length, 1);
});

test("a failing initial comment rolls back the entry in the same D1 batch", async () => {
  const admin = await tenant("rollback");
  const project = await admin.project("Rollback");
  await server.db.prepare(`CREATE TRIGGER reject_test_comment BEFORE INSERT ON comments
    WHEN NEW.body = 'rollback' BEGIN SELECT RAISE(ABORT, 'month_closed'); END`).run();
  try {
    await admin.call("POST", "/entries", 409,
      { project_id: project.id, date: "2026-12-17", minutes: 25, comment: "rollback" });
    assert.deepEqual(await admin.call("GET", "/entries", 200), []);
  } finally {
    await server.db.prepare("DROP TRIGGER reject_test_comment").run();
  }
});
