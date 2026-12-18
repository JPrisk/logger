import { readFile, readdir } from "node:fs/promises";
import { Miniflare } from "miniflare";
import { unstable_readConfig, unstable_splitSqlQuery } from "wrangler";

// Run the deployable bundle with the same compatibility settings as production.
// The demo and integration tests each get a new, disposable D1 database.
export async function localWorker(port = 0) {
  const config = unstable_readConfig({ config: "wrangler.jsonc" });
  const contents = await readFile("dist/worker/index.js", "utf8");
  const runtime = new Miniflare({
    host: "127.0.0.1", port, cf: false, logRequests: false,
    workers: [{
      config: {
        name: "timelog",
        compatibilityDate: config.compatibility_date!,
        compatibilityFlags: config.compatibility_flags,
        env: { DB: { type: "d1", id: "timelog-test" } },
        manifest: {
          mainModule: "index.js",
          modules: { "index.js": { type: "esm", contents } },
        },
      },
    }],
  });
  try {
    const { origin } = await runtime.ready;
    const db = await runtime.getD1Database("DB");
    for (const file of (await readdir("migrations")).filter(f => f.endsWith(".sql")).sort()) {
      const sql = await readFile(`migrations/${file}`, "utf8");
      await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)));
    }
    return { origin, db, close: () => runtime.dispose() };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
