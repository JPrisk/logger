import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface Target { remote?: boolean; persistTo?: string }

export function sqlText(value: string) {
  // Wrangler accepts SQL files, not bound parameters. This encoding also
  // preserves newlines, apostrophes and semicolons in imported text.
  return `CAST(X'${Buffer.from(value).toString("hex")}' AS TEXT)`;
}

function wranglerD1(options: Target, ...args: string[]) {
  if (options.remote && options.persistTo) throw new Error("--persist-to is only for local D1");
  const wrangler = dirname(createRequire(import.meta.url).resolve("wrangler/package.json"));
  const result = spawnSync(process.execPath, [
    join(wrangler, "bin/wrangler.js"), "d1", "execute", "timelog", ...args,
    options.remote ? "--remote" : "--local", "--yes", "--json",
    ...(options.persistTo ? ["--persist-to", options.persistTo] : []),
  ], {
    encoding: "utf8", maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, WRANGLER_HIDE_BANNER: "true" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const message = [result.stderr, result.stdout].join("\n").replace(/X'[0-9a-f]+'/gi, "[redacted]");
    if (message.includes("UNIQUE constraint failed: tenants.slug")) throw new Error("tenant already exists");
    throw new Error(message.trim() || "Wrangler could not apply the SQL file");
  }
  return result.stdout;
}

export function requireEmptyDatabase(options: Target) {
  const raw = wranglerD1(options, "--command", "SELECT count(*) AS tenants FROM tenants");
  if (JSON.parse(raw)[0]?.results?.[0]?.tenants !== 0) {
    throw new Error("Import requires an empty, migrated D1 database.");
  }
}

export async function executeD1(sql: string | Iterable<string>, options: Target) {
  const dir = await mkdtemp(join(tmpdir(), "timelog-d1-"));
  const file = join(dir, "apply.sql");
  try {
    await writeFile(file, sql, { mode: 0o600 });
    wranglerD1(options, "--file", file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
