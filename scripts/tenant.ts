import { Command } from "commander";
import { clean } from "../src/cli/format.ts";
import { cancelled, readPassword } from "../src/cli/secret.ts";
import { hashPassword } from "../src/shared/password.ts";
import { tenantForm } from "../src/shared/validation.ts";
import { executeD1, sqlText, type Target } from "./d1.ts";

const command = new Command("tenant:create")
  .description("Create an organization and its first administrator in D1")
  .requiredOption("--slug <slug>", "tenant login slug")
  .requiredOption("--name <name>", "organization name")
  .requiredOption("--admin <name>", "first admin's name")
  .requiredOption("--email <email>", "first admin's email")
  .option("--password-stdin", "read one password from standard input")
  .option("--remote", "target the deployed D1 database instead of local state")
  .option("--persist-to <directory>", "custom Wrangler local storage directory")
  .parse();

try {
  const options = command.opts<Target & { passwordStdin?: boolean }>();
  const password = await readPassword(!!options.passwordStdin, process.stdin.isTTY && process.stderr.isTTY);
  const result = tenantForm.safeParse({ ...options, password });
  if (!result.success) {
    throw new Error(result.error.issues.map(issue => issue.path.join(".") + " " + issue.message).join("\n"));
  }
  const { slug, name, admin, email } = result.data;
  const values = [slug, name, admin, email, hashPassword(password)].map(sqlText);
  await executeD1(`INSERT INTO new_tenants (slug, name, admin, email, password)
    VALUES (${values.join(", ")});`, options);
  console.log(`Created ${clean(name)} in ${options.remote ? "remote" : "local"} D1. Sign in with timelog login --tenant ${slug} --email ${clean(email)}`);
} catch (error) {
  console.error("tenant:create:", cancelled(error) ? "cancelled" : (error as Error).message);
  process.exitCode = 1;
}
