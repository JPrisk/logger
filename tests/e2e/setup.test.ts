import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { hashSync } from "bcryptjs";
import { password } from "../support.ts";

function command(script: string, args: string[], success = true) {
  const r = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8", input: password + "\n", timeout: 60_000,
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true", WRANGLER_SEND_METRICS: "false" },
  });
  if (r.error) throw r.error;
  assert.equal(r.status === 0, success, r.stderr + r.stdout);
  return success ? r.stdout : r.stderr;
}

test("Wrangler migrations, tenant setup and read-only SQLite import work on isolated local D1", async t => {
  const dir = await mkdtemp(join(tmpdir(), "timelog-d1-test-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const wrangler = "node_modules/wrangler/bin/wrangler.js";
  const target = ["--persist-to", join(dir, "d1")];
  const migrate = ["d1", "migrations", "apply", "timelog", "--local", ...target];
  command(wrangler, migrate);
  command(wrangler, migrate);
  function query(sql: string) {
    return JSON.parse(command(wrangler,
      ["d1", "execute", "timelog", "--command", sql, "--local", "--json", ...target]))[0].results;
  }

  const path = join(dir, "old.sqlite");
  const previous = new DatabaseSync(path);
  previous.exec(await readFile("migrations/0001_timelog.sql", "utf8"));
  previous.prepare("INSERT INTO new_tenants VALUES (?, ?, ?, ?, ?)")
    .run("original", "Old studio", "Renamed user", "renamed@example.com", hashSync(password, 4));
  previous.exec(`
    INSERT INTO projects VALUES (7, 1, 'Renamed project');
    INSERT INTO assignments VALUES (1, 7, 1);
    INSERT INTO entries VALUES (42, 1, 7, 1, '2026-01-30', 45, 'Work',
      '2026-01-30 10:00:00.123456', '2026-01-30 10:00:00', 'Original project', 'Alex', 'old@example.com');
    INSERT INTO comments VALUES (8, 1, 42, 1, 'Apostrophe''s; test',
      '2026-01-30 10:00:00', '2026-01-30 10:00:00', 'Alex');
    INSERT INTO closed_months VALUES (1, '2026-01', 1, 'Alex', '2026-02-11 12:00:00', 1, 45);
    INSERT INTO tokens VALUES ('old-digest', 1, 1, 2000000000);
  `);
  previous.close();
  const before = await readFile(path);
  command("scripts/import-sqlite.ts", [path, ...target]);
  assert.deepEqual(await readFile(path), before);
  assert.deepEqual(query(`SELECT e.id, e.closed_project, e.closed_user, e.created_at, c.closed_author, c.body,
    (SELECT count(*) FROM tokens) AS sessions FROM entries e JOIN comments c ON c.entry_id = e.id`), [{
    id: 42, closed_project: "Original project", closed_user: "Alex", created_at: "2026-01-30T10:00:00.123456Z",
    closed_author: "Alex", body: "Apostrophe's; test", sessions: 0,
  }]);
  assert.match(command("scripts/import-sqlite.ts", [path, ...target], false), /empty, migrated/);

  const create = ["--slug", "Second", "--name", "O'Brien; studio", "--admin", "Pat", "--email",
    "PAT@example.com", "--password-stdin", ...target];
  assert.match(command("scripts/tenant.ts", create), /Created O'Brien; studio/);
  assert.match(command("scripts/tenant.ts", create, false), /tenant already exists/);
  assert.deepEqual(query(`SELECT t.name, u.role, u.email, substr(u.password,1,6) AS scheme
    FROM tenants t JOIN users u ON t.id = u.tenant_id WHERE t.slug='second'`),
    [{ name: "O'Brien; studio", role: "admin", email: "pat@example.com", scheme: "scrypt" }]);
});
