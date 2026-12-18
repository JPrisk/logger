import { pipeline } from "node:stream/promises";
import { input, select } from "@inquirer/prompts";
import type { Command } from "commander";
import type { Month } from "../shared/api.ts";
import { bounds, type Period } from "../shared/period.ts";
import { context, terminal } from "./app.ts";
import { saveFile } from "./files.ts";
import { clean, countLabel, duration, localDate, positiveId, table, timestamp } from "./format.ts";

export interface FilterOptions extends Period {
  project?: string;
  user?: string;
}

interface ExportOptions extends FilterOptions {
  out?: string;
  force?: boolean;
}

export function filterOptions(command: Command) {
  return command.option("--week <date>", "Monday–Sunday week containing YYYY-MM-DD")
    .option("--month <month>", "calendar month YYYY-MM")
    .option("--from <date>", "first date YYYY-MM-DD, inclusive")
    .option("--to <date>", "last date YYYY-MM-DD, inclusive")
    .option("-p, --project <id>", "filter by project")
    .option("--user <id>", "filter by user");
}

function hasPeriod(f: FilterOptions) {
  return [f.week, f.month, f.from, f.to].some(v => v !== undefined);
}

export function query(f: FilterOptions, requirePeriod = false) {
  const params = new URLSearchParams();
  if (requirePeriod || hasPeriod(f)) {
    bounds(f);
    for (const name of ["week", "month", "from", "to"] as const) {
      if (f[name] !== undefined) params.set(name, f[name]);
    }
  }
  if (f.project !== undefined) params.set("project_id", String(positiveId(f.project)));
  if (f.user !== undefined) params.set("user_id", String(positiveId(f.user)));
  return params.size ? "?" + params : "";
}

async function promptPeriod(options: ExportOptions) {
  const today = localDate();
  const type = hasPeriod(options) ? "Range" : await select({
    message: "Report period", choices: ["Week", "Month", "Range"],
  }, terminal);
  if (type === "Week") options.week = await input({ message: "Date in week", default: today }, terminal);
  if (type === "Month") options.month = await input({ message: "Month", default: today.slice(0, 7) }, terminal);
  if (type === "Range") {
    options.from ??= await input({ message: "First date", default: today }, terminal);
    options.to ??= await input({ message: "Last date", default: today }, terminal);
  }
  options.out ??= await input({ message: "Output file (- for stdout)", default: "-" }, terminal);
}

export function reportCommands(root: Command) {
  filterOptions(root.command("export").description("Download a week, month or inclusive date range as CSV"))
    .option("-o, --out <file>", "output file, or - for standard output")
    .option("--force", "replace an existing output file")
    .action(async (options: ExportOptions) => {
      const app = context(root);
      if (app.json) throw new Error("export writes CSV, use entries --json for JSON");
      if (app.interactive && (!hasPeriod(options) || (options.from === undefined) !== (options.to === undefined))) {
        await promptPeriod(options);
      }
      const body = await app.client.csv("/export.csv" + query(options, true));
      const destination = options.out ?? "-";
      if (destination === "-") {
        await pipeline(body, process.stdout, { end: false });
      } else {
        await saveFile(destination, body, !!options.force);
        console.error("Saved", clean(destination));
      }
    });

  const list = async () => {
    const app = context(root);
    const months = await app.client.get<Month[]>("/closed-months");
    app.show(months, values => table(["MONTH", "ENTRIES", "TOTAL", "CLOSED BY", "CLOSED AT"],
      values.map(m => [m.month, m.entries, duration(m.minutes), m.closed_by, timestamp(m.closed_at)]),
      "No months have been closed."));
  };
  const months = root.command("months").description("Review or permanently lock months").action(list);
  months.command("list").description("List closed months").action(list);
  months.command("close [month]").description("Permanently close YYYY-MM for everyone")
    .option("-y, --yes", "skip confirmation")
    .action(async (value: string | undefined, options: { yes?: boolean }) => {
      const app = context(root);
      if (value === undefined && !app.interactive) throw new Error("expected a month in YYYY-MM format");
      const month = value ?? await input({ message: "Month to close", default: localDate().slice(0, 7) }, terminal);
      bounds({ month });
      if (!options.yes) {
        const me = await app.me();
        if (me.user.role !== "admin") throw new Error("only admins can close months");
        await app.confirm(`Permanently lock all entries and comments in ${month} for ${clean(me.tenant)}, including admins?`);
      }
      const result = await app.client.call<Month>("PUT", "/closed-months/" + month);
      app.show(result, m => clean(`Closed ${m.month}  ·  ${countLabel(m.entries)}  ·  ${duration(m.minutes)}`));
    });
}
