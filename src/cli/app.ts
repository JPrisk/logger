import { createInterface } from "node:readline";
import { checkbox, confirm, input, select } from "@inquirer/prompts";
import type { Command } from "commander";
import type { Entry, Identity, Project, User } from "../shared/api.ts";
import { ApiError, Client } from "./client.ts";
import { brief, clean, duration, localDate, positiveId } from "./format.ts";
import { readPassword } from "./secret.ts";

interface GlobalOptions { profile: string; json?: boolean; input: boolean }
export const terminal = { output: process.stderr };

export function context(root: Command) {
  return new App(root.opts<GlobalOptions>());
}

export class App {
  readonly client: Client;
  readonly json: boolean;
  readonly interactive: boolean;
  readonly noInput: boolean;

  constructor(options: GlobalOptions) {
    this.client = new Client(options.profile);
    this.json = !!options.json;
    this.noInput = !options.input || !!process.env.TIMELOG_NO_INPUT || this.json;
    this.interactive = !!(process.stdin.isTTY && process.stderr.isTTY && !this.noInput);
  }

  show<T>(data: T, render: (data: T) => string) {
    console.log(this.json ? JSON.stringify(data) : render(data));
  }

  message(message: string) {
    this.show({ message }, () => message);
  }

  password(stdin = false) {
    return readPassword(stdin, this.interactive);
  }

  async confirm(message: string, yes?: boolean) {
    if (yes) return;
    if (this.interactive) {
      if (await confirm({ message, default: false }, terminal)) return;
    } else if (!this.noInput) {
      // Preserve the non-interactive confirmation used by existing scripts.
      const lines = createInterface({ input: process.stdin });
      for await (const line of lines) {
        if (/^y(es)?$/i.test(line.trim())) return;
        break;
      }
    }
    throw new Error("cancelled, pass --yes to confirm");
  }

  async required(value: string | undefined, flag: string, label: string) {
    if (value !== undefined) return value;
    if (!this.interactive) throw new Error(`required option --${flag} is missing`);
    return input({ message: label, required: true }, terminal);
  }

  async fields(names: string[]) {
    if (!this.interactive) throw new Error("choose at least one field to change");
    return checkbox({ message: "Fields to change", required: true, choices: names }, terminal);
  }

  async pick(label: string, choices: { name: string; value: number }[], current?: number) {
    if (!this.interactive) throw new Error(`expected a positive numeric ${label} ID`);
    if (choices.length) {
      const value = await select({
        message: label,
        default: current,
        choices: [...choices, { name: "Enter an ID", value: 0 }],
      }, terminal);
      if (value) return value;
    }
    return positiveId(await input({ message: label + " ID", required: true }, terminal));
  }

  async project(value?: string, current?: number) {
    if (value !== undefined) return positiveId(value);
    if (!this.interactive) throw new Error("a project ID is required");
    const projects = await this.client.get<Project[]>("/projects");
    return this.pick("Project", projects.map(p => ({ name: `#${p.id}  ${clean(p.name)}`, value: p.id })), current);
  }

  async user(value?: string, current?: number, eligibleOnly = false) {
    if (value !== undefined) return positiveId(value);
    if (!this.interactive) throw new Error("a user ID is required");
    let users: User[] = [];
    try {
      users = await this.client.get<User[]>("/users");
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 403)) throw error;
    }
    return this.pick("User", users.filter(u => !eligibleOnly || (u.active && u.role !== "reporting"))
      .map(u => ({ name: clean(`#${u.id}  ${u.name} <${u.email}>`), value: u.id })), current);
  }

  async entry(value?: string) {
    if (value !== undefined) return positiveId(value);
    if (!this.interactive) throw new Error("an entry ID is required");
    const entries = await this.client.get<Entry[]>("/entries?week=" + localDate());
    return this.pick("Entry this week", entries.map(e => ({
      name: clean(`#${e.id}  ${e.date}  ${duration(e.minutes)}  ${e.project}  ${brief(e.description, 35)}`),
      value: e.id,
    })));
  }

  me() {
    return this.client.get<Identity>("/me");
  }
}
