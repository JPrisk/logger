import { select } from "@inquirer/prompts";
import { Command } from "commander";
import { roles, type Project, type User } from "../shared/api.ts";
import { context, terminal } from "./app.ts";
import { clean, showUsers, table } from "./format.ts";

interface UserOptions {
  name?: string;
  email?: string;
  role?: string;
  active?: string | boolean;
  passwordStdin?: boolean;
  resetPassword?: boolean;
}

function enabled(value: string | boolean) {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "false") return value === "true";
  throw new Error("use --active=true or --active=false");
}

export function teamCommands(root: Command) {
  const listUsers = async () => {
    const app = context(root);
    app.show(await app.client.get<User[]>("/users"), showUsers);
  };
  const users = root.command("users").description("List and manage tenant users").action(listUsers);
  users.command("list").description("List tenant users").action(listUsers);

  async function saveUser(options: UserOptions, edit: boolean, target?: string) {
    const app = context(root);
    const path = edit ? "/users/" + await app.user(target) : "/users";
    const fields = edit && !Object.keys(options).length
      ? await app.fields(["name", "email", "role", "active", "password"]) : [];
    const payload: Partial<User> & { password?: string } = {};
    if (!edit || options.name !== undefined || fields.includes("name")) {
      payload.name = await app.required(options.name, "name", "Display name");
    }
    if (!edit || options.email !== undefined || fields.includes("email")) {
      payload.email = await app.required(options.email, "email", "Login email");
    }
    if (!edit || options.role !== undefined || fields.includes("role")) {
      const role = options.role ?? (app.interactive
        ? await select({ message: "Role", choices: [...roles], default: "staff" }, terminal)
        : undefined);
      if (!roles.some(r => r === role)) throw new Error("use --role admin, reporting or staff");
      payload.role = role as User["role"];
    }
    if (options.active !== undefined) payload.active = enabled(options.active);
    if (fields.includes("active")) {
      payload.active = await select({ message: "Account status", choices: [
        { name: "Active", value: true }, { name: "Disabled", value: false },
      ] }, terminal);
    }
    if (!edit || options.resetPassword || options.passwordStdin || fields.includes("password")) {
      payload.password = await app.password(options.passwordStdin);
    }
    const user = await app.client.call<User>(edit ? "PATCH" : "POST", path, payload);
    app.show(user, u => clean(`Saved user #${u.id}  ${u.name} <${u.email}>  ·  ${u.role}  ·  active=${u.active}`));
  }

  function userOptions(command: Command) {
    return command.option("--name <name>", "display name").option("--email <email>", "login email")
      .option("--role <role>", "admin, reporting or staff")
      .option("--password-stdin", "set a password from standard input");
  }
  userOptions(users.command("add").description("Create an account and set its password"))
    .action((opts: UserOptions) => saveUser(opts, false));
  userOptions(users.command("edit [user]").description("Edit an account or reset its password"))
    .option("--active [boolean]", "use --active=false to disable and revoke access")
    .option("--reset-password", "prompt for a new password")
    .action((id: string | undefined, opts: UserOptions) => saveUser(opts, true, id));

  const listProjects = async () => {
    const app = context(root);
    const rows = await app.client.get<Project[]>("/projects");
    app.show(rows, projects => table(["ID", "PROJECT"], projects.map(p => [p.id, p.name]), "No projects available."));
  };
  const projects = root.command("projects").description("List projects and manage assignments").action(listProjects);
  projects.command("list").description("List visible projects").action(listProjects);
  async function saveProject(name: string | undefined, edit: boolean, id?: string) {
    const app = context(root);
    const path = edit ? "/projects/" + await app.project(id) : "/projects";
    const project = await app.client.call<Project>(edit ? "PATCH" : "POST", path, {
      name: await app.required(name, "name", "Project name"),
    });
    app.show(project, p => clean(`Saved project #${p.id}  ${p.name}`));
  }
  projects.command("add").description("Create a project").option("--name <name>", "project name")
    .action((opts: { name?: string }) => saveProject(opts.name, false));
  projects.command("edit [project]").description("Rename a project").option("--name <name>", "project name")
    .action((id: string | undefined, opts: { name?: string }) => saveProject(opts.name, true, id));
  projects.command("members [project]").description("List a project's assigned users")
    .action(async (id?: string) => {
      const app = context(root);
      const project = await app.project(id);
      app.show(await app.client.get<User[]>(`/projects/${project}/members`), showUsers);
    });
  for (const remove of [false, true]) {
    projects.command((remove ? "unassign" : "assign") + " [project] [user]")
      .description(remove ? "Remove an assignment" : "Assign a user to a project")
      .action(async (pid?: string, uid?: string) => {
        const app = context(root);
        const project = await app.project(pid);
        const user = await app.user(uid, undefined, !remove);
        await app.client.call(remove ? "DELETE" : "PUT", `/projects/${project}/members/${user}`);
        app.message(remove ? `Unassigned user #${user} from project #${project}.` :
          `Assigned user #${user} to project #${project}.`);
      });
  }
}
