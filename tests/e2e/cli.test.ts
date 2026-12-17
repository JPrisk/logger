import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { parse } from "csv-parse/sync";
import { localWorker } from "../../scripts/local.ts";
import type { Comment, Entry, Identity, Month, Project, User } from "../../src/shared/api.ts";
import { password, provision, type Local } from "../support.ts";

let server: Local;
let dir: string;
const cli = resolve("dist/timelog.js");

before(async () => {
  dir = await mkdtemp(join(tmpdir(), "timelog-cli-"));
  server = await localWorker();
  await provision(server, "acme");
});
after(async () => {
  await server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

interface Result { code: number; stdout: string; stderr: string }

function run(profile: string, args: string[], stdin = ""): Promise<Result> {
  return new Promise(resolve => {
    // A changed TIMELOG_URL must never override a saved profile's origin.
    const env = {
      TIMELOG_URL: args.includes("login") ? server.origin : "http://127.0.0.1:1",
      TIMELOG_CONFIG_DIR: join(dir, "profiles"),
      TIMELOG_PROFILE: "unused",
    };
    const child = execFile(process.execPath, [cli, "--profile", profile, ...args],
      { cwd: dir, env, timeout: 20_000 }, (err, stdout, stderr) => {
        resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr });
      });
    child.stdin!.end(stdin);
  });
}

async function ok(profile: string, args: string[], stdin = "") {
  const r = await run(profile, args, stdin);
  assert.equal(r.code, 0, `${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

async function json<T>(profile: string, args: string[], stdin = ""): Promise<T> {
  return JSON.parse(await ok(profile, [...args, "--json"], stdin));
}

async function fails(profile: string, args: string[], reason: RegExp, stdin = "") {
  const r = await run(profile, args, stdin);
  assert.notEqual(r.code, 0);
  assert.equal(r.stdout, "");
  assert.match(r.stderr, reason);
}

test("help and input validation work offline, including with redirected input", async () => {
  for (const args of [[], ["--help"], ["entries", "--help"], ["help", "months", "close"], ["help", "users", "edit"]]) {
    assert.match(await ok("absent", args), /Usage:/);
  }
  for (const args of [
    ["entries", "--project=-4"], ["entries", "--week", "2026-02-31"], ["entries", "--month="],
    ["export", "--month", "2026-01", "--user", "0"], ["export", "--from=2026-01-01"],
    ["export", "--month=2026-01", "--week=2026-01-01"], ["export"], ["entries", "show", "0"],
    ["entries", "edit", "1"], ["log", "-p", "2", "-d", "0"], ["log", "-p", "1"],
    ["login", "--tenant=test", "--email=user@example.org", "--server=http://evil.example.org"],
  ]) {
    const result = await run("absent", args);
    assert.notEqual(result.code, 0, args.join(" "));
    assert.doesNotMatch(result.stderr, /no login/);
  }
  await fails("../bad", ["whoami"], /profile must/);
  await fails("absent", ["--no-input", "log"], /--project/);
  await fails("absent", ["--json", "export", "--month=2026-12"], /writes CSV/);
});

test("real CLI profiles, permission boundaries, safe downloads and permanent closure", async () => {
  for (const role of ["admin", "staff", "reporting"]) {
    if (role !== "admin") {
      await json<User>("admin", ["users", "add", "--role", role, "--name", role,
        "--email", role + "@example.com", "--password-stdin"], password + "\n");
    }
    const identity = await json<Identity>(role,
      ["login", "--tenant=acme", "--email=" + role + "@example.com", "--password-stdin"], password + "\r\n");
    assert.deepEqual(Object.keys(identity).sort(), ["tenant", "user"]);
    assert.equal(identity.user.role, role);
    assert.equal(identity.tenant, "acme");
    const file = join(dir, "profiles", role + ".json");
    if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal(JSON.parse(await readFile(file, "utf8")).server, server.origin);
  }

  const users = await json<User[]>("admin", ["users", "list"]);
  const uid = String(users.find(u => u.role === "staff")!.id);
  const project = await json<Project>("admin", ["projects", "add", "--name", "Field work"]);
  const pid = String(project.id);
  await ok("admin", ["projects", "assign", pid, uid]);
  assert.match(await ok("staff", ["projects"]), /Field work/);
  assert.match(await ok("reporting", ["projects", "members", pid]), /staff@example.com/);
  const entry = await json<Entry>("staff", ["log", "-p", pid, "-d", "1h30m", "--date", "2026-12-16",
    "--description", "Workshop, onsite"]);
  assert.equal(entry.user_id, Number(uid));
  assert.equal(entry.minutes, 90);
  const eid = String(entry.id);
  await ok("staff", ["entries", "edit", eid, "--duration=2h"]);
  const note = await json<Comment>("staff", ["entries", "comment", eid, "--text", "Updated time"]);
  await ok("staff", ["comments", "edit", String(note.id), "-t", "Updated time ✓"]);
  assert.match(await ok("reporting", ["entries", "show", eid]), /Updated time ✓/);
  assert.match(await ok("reporting", ["entries", "--week", "2026-12-14"]), /Total  2h/);
  await fails("reporting", ["entries", "edit", eid, "--duration=1h"], /HTTP 403/);
  await fails("staff", ["export", "--month=2026-12"], /HTTP 403/);
  const download = ["export", "--from=2026-12-16", "--to=2026-12-16", "--out=times.csv"];
  assert.equal(await ok("reporting", download), "");
  const data = await readFile(join(dir, "times.csv"), "utf8");
  const rows: string[][] = parse(data);
  assert.equal(rows.length, 2);
  assert.equal(rows[1]![7], "120");
  assert.equal(rows[1]![9], "Workshop, onsite");
  assert.match(rows[1]![10]!, /Updated time ✓/);
  await fails("reporting", download, /already exists/);
  await ok("reporting", [...download, "--force"]);
  assert.equal(await ok("reporting", ["export", "--month", "2026-12", "-o", "-"]), data);
  await fails("admin", ["months", "close", "2026-12"], /cancelled/, "n\n");
  const closed = await json<Month>("admin", ["months", "close", "2026-12", "-y"]);
  assert.equal(closed.minutes, 120);
  assert.match(await ok("reporting", ["months", "list"]), /2026-12/);
  await fails("admin", ["entries", "edit", eid, "--duration=140"], /HTTP 409/);
  await fails("staff", ["log", "-p", pid, "-d", "30m", "--date=2026-12-03"], /HTTP 409/);

  const second = await json<Project>("admin", ["projects", "add", "--name", "Second"]);
  const extra = await json<Entry>("admin", ["entries", "add", "-p", pid, "-d", "1.5h",
    "--user", uid, "--date", "2027-01-02", "--description", "Clear this"]);
  assert.equal(extra.user_id, Number(uid));
  const edited = await json<Entry>("admin", ["entries", "edit", String(extra.id),
    "--project", String(second.id), "--description", ""]);
  assert.equal(edited.project_id, second.id);
  assert.equal(edited.description, "");
  const filtered = await json<Entry[]>("admin", ["entries", "list", "--project", String(second.id), "--user", uid]);
  assert.deepEqual(filtered, [edited]);
  const another = await json<Comment>("admin", ["comments", "add", String(extra.id), "-t", "Another"]);
  await ok("admin", ["comments", "delete", String(another.id), "--yes"]);
  await fails("admin", ["entries", "delete", String(extra.id), "--no-input"], /cancelled/, "y\n");
  await ok("admin", ["entries", "delete", String(extra.id)], "yes\n");
  await ok("admin", ["projects", "edit", pid, "--name", "New name"]);
  await ok("admin", ["projects", "unassign", pid, uid]);
  assert.deepEqual(await json("staff", ["projects", "list"]), []);
  await ok("admin", ["users", "edit", uid, "--active=false"]);
  await fails("staff", ["whoami"], /session expired or revoked/);
  await ok("staff", ["logout"]);
  await fails("staff", ["whoami"], /no login/);
  await ok("admin", ["users", "edit", uid, "--active=true", "--password-stdin"], password);
  await ok("reporting", ["whoami"]);
  await ok("reporting", ["logout"]);
  await fails("reporting", ["whoami"], /no login/);
});
