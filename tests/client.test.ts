import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "../src/cli/client.ts";
import { readProfile } from "../src/cli/files.ts";

test("the CLI refuses redirects and revokes a token if it cannot save the login", async t => {
  const dir = await mkdtemp(join(tmpdir(), "timelog-client-"));
  const previous = process.env.TIMELOG_CONFIG_DIR;
  process.env.TIMELOG_CONFIG_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.TIMELOG_CONFIG_DIR;
    else process.env.TIMELOG_CONFIG_DIR = previous;
    await rm(dir, { force: true, recursive: true });
  });

  const trace: string[] = [];
  const server = createServer((req, res) => {
    req.resume();
    trace.push(`${req.method} ${req.url} ${req.headers.authorization ?? "-"}`);
    if (req.url === "/api/sessions") {
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ token: "test-token" }));
    } else if (req.url === "/api/sessions/current") {
      res.writeHead(204);
      res.end();
    } else if (req.url === "/api/me") {
      res.writeHead(307, { Location: "/redirect" });
      res.end();
    } else {
      res.writeHead(200);
      res.end("Unexpected request");
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const client = new Client("account");
  await writeFile(client.file, "null");
  await assert.rejects(readProfile(client.file, "account"), /invalid profile/);
  await writeFile(client.file, JSON.stringify({ server: origin, token: "saved" }));
  await assert.rejects(client.get("/me"), /HTTP 307/);
  const other = new Client("conflict");
  await mkdir(other.file);
  await assert.rejects(other.login(origin, "acme", "alex@example.com", "test-password"));
  assert.deepEqual(trace, [
    "GET /api/me Bearer saved",
    "POST /api/sessions -",
    "DELETE /api/sessions/current Bearer test-token",
  ]);
  assert.deepEqual((await readdir(dir)).sort(), ["account.json", "conflict.json"]);
});
