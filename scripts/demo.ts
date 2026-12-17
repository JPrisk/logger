import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "../src/cli/client.ts";
import { localDate, showEntries } from "../src/cli/format.ts";
import type { Entry, Project, User } from "../src/shared/api.ts";
import { hashPassword } from "../src/shared/password.ts";
import { localWorker } from "./local.ts";

async function seed(server: Awaited<ReturnType<typeof localWorker>>) {
  const password = randomBytes(24).toString("hex");
  for (const slug of ["studio", "orchard"]) {
    await server.db.prepare("INSERT INTO new_tenants VALUES (?, ?, ?, ?, ?)")
      .bind(slug, slug, "Alex Morgan", "admin@example.com", hashPassword(password)).run();
  }
  const admin = new Client("admin");
  const other = new Client("other");
  const staff = new Client("staff");
  const reporting = new Client("reporting");
  await admin.login(server.origin, "studio", "admin@example.com", password);
  await other.login(server.origin, "orchard", "admin@example.com", password);
  const sam = await admin.call<User>("POST", "/users",
    { name: "Sam Taylor", email: "staff@example.com", role: "staff", password });
  await admin.call("POST", "/users",
    { name: "Robin Patel", email: "reporting@example.com", role: "reporting", password });
  await staff.login(server.origin, "studio", sam.email, password);
  await reporting.login(server.origin, "studio", "reporting@example.com", password);
  const brand = await admin.call<Project>("POST", "/projects", { name: "Brand refresh" });
  const site = await admin.call<Project>("POST", "/projects", { name: "Website launch" });
  const harvest = await other.call<Project>("POST", "/projects", { name: "Harvest planning" });
  await admin.call("PUT", `/projects/${brand.id}/members/${sam.id}`);
  const date = localDate();
  await staff.call("POST", "/entries", { project_id: brand.id, date, minutes: 90,
    description: "Design review", comment: "Shared updated mockups" });
  await admin.call("POST", "/entries", { project_id: site.id, date, minutes: 45, description: "Plan deployment" });
  await other.call("POST", "/entries", { project_id: harvest.id, date, minutes: 120, description: "Review schedule" });
  return { entries: await reporting.get<Entry[]>("/entries"), project: brand.id, month: date.slice(0, 7) };
}

const port = Number(process.env.DEMO_PORT ?? 8123);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("DEMO_PORT must be between 1 and 65535");
const dir = mkdtempSync(join(tmpdir(), "timelog-demo-"));
const cleanProfiles = () => rmSync(dir, { recursive: true, force: true });
process.once("exit", cleanProfiles);
const done = new Promise<void>(resolve => {
  // npm can forward the same signal the terminal already sent to the child.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => resolve());
});
process.env.TIMELOG_CONFIG_DIR = dir;
try {
  const server = await localWorker(port);
  try {
    const { entries, project, month } = await seed(server);
    console.log(`
Timelog demo  ·  ${server.origin}

${showEntries(entries)}

In a second terminal in the project directory, run

  export TIMELOG_CONFIG_DIR='${dir.replaceAll("'", "'\\''")}'
  ./dist/timelog.js --profile staff projects
  ./dist/timelog.js --profile staff log -p ${project} -d 45m --description "New designs"
  ./dist/timelog.js --profile reporting export --month ${month}
  ./dist/timelog.js --profile admin users
  ./dist/timelog.js --profile other entries

The other profile belongs to a separate tenant.
Press Ctrl+C here to remove the demo database and profiles.`);
    await done;
  } finally {
    await server.close();
  }
} finally {
  cleanProfiles();
  process.off("exit", cleanProfiles);
}
