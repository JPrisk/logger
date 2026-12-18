import { input } from "@inquirer/prompts";
import type { Command } from "commander";
import type { Comment, Entry } from "../shared/api.ts";
import { isDate } from "../shared/period.ts";
import { context, terminal, type App } from "./app.ts";
import { clean, duration, localDate, parseDuration, positiveId, showEntries, showEntry } from "./format.ts";
import { filterOptions, query, type FilterOptions } from "./reports.ts";

interface TimeOptions {
  project?: string;
  user?: string;
  duration?: string;
  date?: string;
  description?: string;
  comment?: string;
}

function timeOptions(command: Command) {
  return command.option("-p, --project <id>", "project ID")
    .option("--user <id>", "log on behalf of a user (admin)")
    .option("-d, --duration <duration>", "whole minutes or a duration such as 1h30m")
    .option("--date <date>", "work date in YYYY-MM-DD format")
    .option("--description <text>", "work description");
}

async function fillTime(app: App, options: TimeOptions, current?: Entry) {
  const { user } = await app.me();
  const fields = current ? await app.fields([
    "project", "duration", "date", "description", ...(user.role === "admin" ? ["user"] : []),
  ]) : ["project", "duration", "date", "description", "comment"];
  if (fields.includes("project") && options.project === undefined) {
    options.project = String(await app.project(undefined, current?.project_id));
  }
  if (fields.includes("user")) {
    options.user = String(await app.user(undefined, current?.user_id, true));
  }
  if (fields.includes("duration")) {
    options.duration ??= await input({
      message: "Duration (minutes or 1h30m)", required: true,
      default: current ? duration(current.minutes) : undefined,
      validate(value) {
        try { parseDuration(value); return true; } catch (error) { return (error as Error).message; }
      },
    }, terminal);
  }
  if (fields.includes("date")) {
    options.date ??= await input({ message: "Work date", default: current?.date ?? localDate(),
      validate: date => isDate(date) || "Use YYYY-MM-DD" }, terminal);
  }
  if (fields.includes("description")) {
    options.description ??= await input({ message: "Description", default: current && clean(current.description),
      prefill: "editable" }, terminal);
  }
  if (fields.includes("comment")) {
    options.comment ??= await input({ message: "Comment (optional)" }, terminal);
  }
}

async function saveTime(app: App, options: TimeOptions, edit = false, value?: string) {
  const path = edit ? "/entries/" + await app.entry(value) : "/entries";
  if (edit && !Object.keys(options).length) {
    if (!app.interactive) throw new Error("choose a field to change, see entries edit --help");
    await fillTime(app, options, await app.client.get<Entry>(path));
  }
  if (!edit && (options.project === undefined || options.duration === undefined)) {
    if (!app.interactive) throw new Error("log requires --project and --duration");
    await fillTime(app, options);
  }
  const date = options.date ?? (edit ? undefined : localDate());
  if (date !== undefined && !isDate(date)) throw new Error("use a valid date in YYYY-MM-DD format");
  const entry = await app.client.call<Entry>(edit ? "PATCH" : "POST", path, {
    project_id: options.project === undefined ? undefined : positiveId(options.project),
    user_id: options.user === undefined ? undefined : positiveId(options.user),
    minutes: options.duration === undefined ? undefined : parseDuration(options.duration),
    date, description: options.description, comment: options.comment,
  });
  app.show(entry, showEntry);
}

export function timeCommands(root: Command) {
  function add(command: Command) {
    timeOptions(command.description("Log time on a project"))
      .option("--comment <text>", "add an initial comment")
      .action((opts: TimeOptions) => saveTime(context(root), opts));
  }

  add(root.command("log"));
  const list = async (opts: FilterOptions) => {
    const app = context(root);
    app.show(await app.client.get<Entry[]>("/entries" + query(opts)), showEntries);
  };
  // Keep filters on the default subcommand. Parent options would consume
  // --project and --user before 'entries add' or 'entries edit' could see them.
  const entries = root.command("entries").description("List, inspect and edit time entries")
    .addHelpText("after", "\nWithout a subcommand, lists entries. See timelog entries list --help for filters.");
  filterOptions(entries.command("list", { isDefault: true }).description("List entries and total time")).action(list);
  add(entries.command("add"));
  timeOptions(entries.command("edit [entry]").description("Update selected fields of an open entry"))
    .action((entry: string | undefined, opts: TimeOptions) => saveTime(context(root), opts, true, entry));
  entries.command("show [entry]").description("Show an entry and its comments")
    .action(async (entry?: string) => {
      const app = context(root);
      app.show(await app.client.get<Entry>("/entries/" + await app.entry(entry)), showEntry);
    });

  const comments = root.command("comments").description("Add, edit or remove comments");
  function comment(command: Command, edit = false) {
    command.description(edit ? "Edit a comment by its ID" : "Add a comment to an entry")
      .option("-t, --text <text>", "comment text")
      .action(async (target: string | undefined, opts: { text?: string }) => {
        const app = context(root);
        const id = edit ? (target === undefined ? await app.pick("Comment", []) : positiveId(target))
          : await app.entry(target);
        const text = await app.required(opts.text, "text", "Comment");
        const note = await app.client.call<Comment>(edit ? "PATCH" : "POST",
          edit ? "/comments/" + id : `/entries/${id}/comments`, { text });
        app.show(note, n => clean(`Comment #${n.id}  ·  Entry #${n.entry_id}  ·  ${n.author}`) + "\n" + clean(n.text));
      });
  }
  comment(entries.command("comment [entry]"));
  comment(comments.command("add [entry]"));
  comment(comments.command("edit [comment]"), true);
  for (const [parent, noun] of [[entries, "entry"], [comments, "comment"]] as const) {
    parent.command(`delete [${noun}]`).description(`Delete an open ${noun} (admin)`)
      .option("-y, --yes", "skip confirmation")
      .action(async (value: string | undefined, opts: { yes?: boolean }) => {
        const app = context(root);
        const target = value !== undefined ? positiveId(value)
          : noun === "entry" ? await app.entry() : await app.pick("Comment", []);
        const prompt = noun === "entry" ? `Delete entry #${target} and all its comments?` : `Delete comment #${target}?`;
        await app.confirm(prompt, opts.yes);
        await app.client.call("DELETE", `/${parent.name()}/${target}`);
        app.message(`Deleted ${noun} #${target}.`);
      });
  }
}
