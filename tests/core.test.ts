import { strict as assert } from "node:assert";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "csv-parse/sync";
import { serverURL } from "../src/cli/client.ts";
import { readProfile, saveFile } from "../src/cli/files.ts";
import { clean, duration, parseDuration } from "../src/cli/format.ts";
import { bounds, isDate } from "../src/shared/period.ts";
import { newUser, tenantForm } from "../src/shared/validation.ts";
import { csvRow } from "../src/worker/reports.ts";

test("calendar boundaries are inclusive and independent of the local time zone", () => {
  for (const week of ["2026-12-28", "2027-01-03"]) {
    assert.deepEqual(bounds({ week }), { from: "2026-12-28", to: "2027-01-03" });
  }
  for (const [month, last] of Object.entries({
    "2024-02": "29", "2026-02": "28", "2026-12": "31", "2100-02": "28", "0001-01": "31", "9999-12": "31",
  })) {
    assert.deepEqual(bounds({ month }), { from: month + "-01", to: month + "-" + last });
  }
  const range = { from: "2026-12-31", to: "2027-01-01" };
  assert.deepEqual(bounds(range), range);
  assert.ok(isDate("0001-01-01"));
  for (const query of [
    {}, { week: "2026-02-29" }, { week: "9999-12-31" }, { month: "2026-5" }, { month: "0000-01" },
    { from: "2026-02-11" }, { from: "2026-02-11", to: "2026-02-10" },
    { week: "2026-01-01", month: "2026-01" }, { month: "2026-01", ...range },
  ]) assert.throws(() => bounds(query));
});

test("durations round-trip as whole minutes with a one-day maximum", () => {
  for (const [input, minutes] of Object.entries({
    "1": 1, "45m": 45, "1h30m": 90, "1.5h": 90, "60s": 1, "24h": 1440, "1h15m60s": 76,
  })) assert.equal(parseDuration(input), minutes);
  for (const bad of ["", "0", "-1", "1.5", "2.5m", "25h", "1441", "30s", "1m?1m", "1hfoo"]) {
    assert.throws(() => parseDuration(bad));
  }
  for (let minutes = 1; minutes <= 1440; minutes++) {
    assert.equal(parseDuration(duration(minutes)), minutes);
  }
});

test("profiles bind to HTTPS origins or loopback and reject paths and credentials", () => {
  for (const origin of ["https://timelog.example", "http://127.0.0.1:8000", "http://localhost:8000/", "http://[::1]:8000"]) {
    assert.equal(serverURL(origin), new URL(origin).origin);
  }
  for (const bad of [
    "http://remote.example", "http://localhost.evil.com", "https://foo.example/path", "http://user@localhost",
    "file:///tmp/api", "https://example.com?x", "https://example.com/#", "https://example.com/..", "", "http://127.evil",
  ]) assert.throws(() => serverURL(bad));
});

test("password length counts code points and bytes and preserves spaces", () => {
  const values = { name: "Alex", email: "A@EXAMPLE.COM", role: "admin" };
  const valid = newUser.parse({ ...values, password: "  " + "🐙".repeat(17) + "  " });
  assert.equal(valid.password.length, 38);
  assert.equal(valid.email, "a@example.com");
  assert.equal(newUser.safeParse({ ...values, password: "🐙".repeat(19) }).success, false);
  assert.equal(newUser.safeParse({ ...values, password: "🐙".repeat(11) }).success, false);
  assert.equal(tenantForm.safeParse({ ...valid, admin: "Alex", slug: "a--b" }).success, false);
});

test("terminal output removes controls, CSV neutralizes formulas without losing text", () => {
  assert.equal(clean("normal\n\u001b[31m\u202etext"), "normal  [31m text");
  for (const prefix of ["=", "+", "-", "@", "\t@", "\ufeff= ", "  \u0001＝", "＠", "＋", "－"]) {
    const description = prefix + "a,b";
    const row = csvRow({
      id: 1, date: "2026-05-01", project_id: 2, project: "Alpha", user_id: 3, user: "Sam",
      email: "sam@example.com", minutes: 5, description, closed: false, created_at: "", updated_at: "",
    });
    const [cells] = parse(row);
    assert.ok(cells);
    assert.equal(cells[9], "'" + description);
    assert.equal(cells[8], "0.08");
  }
});

test("downloads survive interrupted replacements and reject symlink profiles", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "timelog-write-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const file = join(dir, "result.csv");
  await saveFile(file, "first", false);
  await assert.rejects(saveFile(file, "second", false), /already exists/);
  let started = false;
  const broken = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (started) return controller.error(new Error("interrupted"));
      controller.enqueue(new TextEncoder().encode("partial"));
      started = true;
    },
  });
  await assert.rejects(saveFile(file, broken, true), /interrupted/);
  assert.equal(await readFile(file, "utf8"), "first");
  await saveFile(file, "new", true);
  assert.equal(await readFile(file, "utf8"), "new");
  assert.deepEqual(await readdir(dir), ["result.csv"]);
  const link = join(dir, "profile.json");
  await writeFile(file, JSON.stringify({ server: "https://example.com", token: "secret" }));
  if (process.platform !== "win32") {
    await symlink(file, link);
    await assert.rejects(readProfile(link, "profile"));
  }
});
