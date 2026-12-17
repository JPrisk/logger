#!/usr/bin/env node
import { select, Separator } from "@inquirer/prompts";
import { Command } from "commander";
import { context, terminal } from "./app.ts";
import { localURL, serverURL } from "./client.ts";
import { clean, showIdentity } from "./format.ts";
import { reportCommands } from "./reports.ts";
import { cancelled } from "./secret.ts";
import { teamCommands } from "./team.ts";
import { timeCommands } from "./time.ts";

interface LoginOptions {
  server: string;
  email?: string;
  tenant?: string;
  passwordStdin?: boolean;
}

function accountCommands(root: Command) {
  root.command("login").description("Save a login for a tenant")
    .option("--tenant <slug>", "tenant login slug")
    .option("--email <email>", "your email address")
    .option("--server <origin>", "API origin", process.env.TIMELOG_URL || localURL)
    .option("--password-stdin", "read the password from standard input")
    .action(async (opts: LoginOptions) => {
      const app = context(root);
      const server = serverURL(opts.server);
      const tenant = await app.required(opts.tenant, "tenant", "Tenant");
      const email = await app.required(opts.email, "email", "Email");
      const me = await app.client.login(server, tenant, email, await app.password(opts.passwordStdin));
      app.show(me, value => showIdentity(value, app.client.profile));
    });
  root.command("whoami").description("Show the signed-in user, role and tenant")
    .action(async () => {
      const app = context(root);
      app.show(await app.me(), me => showIdentity(me, app.client.profile));
    });
  root.command("logout").description("Revoke the session and remove the saved login")
    .action(async () => {
      const app = context(root);
      await app.client.logout();
      app.message("Signed out of " + app.client.profile + ".");
    });
}

async function menu() {
  const choices = [
    ["Time tracking", ["log", "entries", "entries show", "entries edit", "entries delete",
      "comments add", "comments edit", "comments delete"]],
    ["Team and reports", ["projects", "projects add", "projects edit", "projects members",
      "projects assign", "projects unassign", "users", "users add", "users edit", "months", "months close", "export"]],
    ["Account", ["login", "whoami", "logout"]],
  ] as const;
  return select({
    message: "Timelog", pageSize: 14,
    choices: choices.flatMap(([title, names]) => [new Separator(title), ...names]),
  }, terminal);
}

async function run(args: string[]) {
  const root = new Command("timelog")
    .description("Track project time, comments and monthly reports")
    .configureHelp({ showGlobalOptions: true })
    .option("--profile <name>", "named login to use", process.env.TIMELOG_PROFILE || "default")
    .option("--json", "print machine-readable JSON")
    .option("--no-input", "disable prompts")
    .addHelpText("after", `
Examples
  timelog login --tenant acme --email sam@example.com
  timelog projects
  timelog log --project 3 --duration 1h30m --description "Client workshop"
  timelog entries --week 2026-12-16
  timelog export --month 2026-12 --out december.csv`);
  root.commandsGroup("Time tracking");
  timeCommands(root);
  root.commandsGroup("Team and reports");
  teamCommands(root);
  reportCommands(root);
  root.commandsGroup("Account");
  accountCommands(root);
  root.commandsGroup("Help");
  root.command("help [path...]").description("Show help for a command or subcommand")
    .action((path: string[]) => {
      let current = root;
      for (const name of path) {
        const child = current.commands.find(command => command.name() === name);
        if (!child) throw new Error(`unknown command "${name}"`);
        current = child;
      }
      current.outputHelp();
    });
  root.action(async () => {
    const app = context(root);
    if (!app.interactive) return root.outputHelp();
    const command = await menu();
    return run(["--profile", app.client.profile, ...command.split(" ")]);
  });
  await root.parseAsync(args, { from: "user" });
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  console.error("timelog:", cancelled(error) ? "cancelled" : clean((error as Error).message));
  process.exitCode = 1;
}
