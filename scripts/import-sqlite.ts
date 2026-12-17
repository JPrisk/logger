import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { Command } from "commander";
import { executeD1, requireEmptyDatabase, sqlText, type Target } from "./d1.ts";

// Load parents first. Existing name snapshots must be in place before the
// closure trigger runs. Leave the old session, cache and migration tables out.
const tables = {
  tenants: "id slug name",
  users: "id tenant_id name email role active password",
  projects: "id tenant_id name",
  assignments: "tenant_id project_id user_id",
  entries: "id tenant_id project_id user_id work_date minutes description created_at updated_at closed_project closed_user closed_email",
  comments: "id tenant_id entry_id author_id body created_at updated_at closed_author",
  closed_months: "tenant_id month closed_by_id closed_by closed_at entries minutes",
};

function literal(column: string, value: SQLOutputValue | undefined) {
  if (value === null) return "NULL";
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value !== "string") throw new Error(`Unexpected value in ${column}`);
  if (column === "password" && !/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(value)) {
    throw new Error("Expected a bcrypt password hash in the legacy users table.");
  }
  if (column.endsWith("_at")) {
    // The previous SQLite driver stored UTC, sometimes down to nanoseconds.
    const utc = value.replace(" ", "T").replace(/(Z|\+00:00)$/, "") + "Z";
    if (!Number.isFinite(Date.parse(utc))) throw new Error(`Unexpected timestamp in ${column}`);
    return sqlText(utc);
  }
  return sqlText(value);
}

function* statements(db: DatabaseSync) {
  for (const [table, list] of Object.entries(tables)) {
    const columns = list.split(" ");
    const names = columns.join(", ");
    const prefix = `INSERT INTO ${table} (${names}) VALUES `;
    const rows = db.prepare(`SELECT ${names} FROM ${table} ORDER BY rowid`).iterate();
    let batch = "";
    for (const row of rows) {
      const tuple = "(" + columns.map(name => literal(name, row[name])).join(",") + ")";
      // Keep each statement comfortably below D1's 100 KB limit.
      if (batch && batch.length + tuple.length > 80_000) {
        yield prefix + batch + ";\n";
        batch = "";
      }
      batch += (batch ? "," : "") + tuple;
    }
    if (batch) yield prefix + batch + ";\n";
  }
}

const command = new Command("db:import:sqlite")
  .description("Copy a legacy Timelog SQLite snapshot into an empty, migrated D1 database")
  .argument("<source>", "path to the legacy database")
  .option("--remote", "target the deployed D1 database")
  .option("--persist-to <directory>", "custom Wrangler local storage directory")
  .parse();

try {
  const options = command.opts<Target>();
  const source = new DatabaseSync(command.args[0]!, { readOnly: true });
  try {
    source.exec("BEGIN");
    if (!source.prepare("SELECT 1 FROM tenants LIMIT 1").get()) throw new Error("No tenants in the source.");
    if (source.prepare("PRAGMA foreign_key_check").get()) throw new Error("The source has invalid references.");
    requireEmptyDatabase(options);
    await executeD1(statements(source), options);
    console.log(`Imported Timelog into ${options.remote ? "remote" : "local"} D1. Sign in again to create a new session.`);
  } finally {
    source.close();
  }
} catch (error) {
  console.error("db:import:sqlite:", (error as Error).message);
  process.exitCode = 1;
}
