import { chmod } from "node:fs/promises";
import { build } from "esbuild";

const outfile = "dist/timelog.js";
await build({
  entryPoints: ["src/cli/main.ts"],
  outfile,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
await chmod(outfile, 0o755);
