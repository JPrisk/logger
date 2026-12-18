import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { allow, handleError, identity, type Env } from "./http.ts";
import { authenticate, login, logout } from "./sessions.ts";
import * as team from "./team.ts";
import * as time from "./entries.ts";
import { closeMonth, months, report } from "./reports.ts";

const app = new Hono<Env>();
app.onError(handleError);
app.notFound((c) => c.json({ message: "Not found." }, 404));
app.get("/up", async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1 FROM tenants LIMIT 1").first();
    return c.json({ status: "ok" });
  } catch {
    return c.json({ status: "database unavailable" }, 503);
  }
});

const api = new Hono<Env>();
api.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});
api.use("*", bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => c.json({ message: "Request body too large." }, 413),
}));
api.post("/sessions", login);
api.use("*", authenticate);

const admin = allow("admin");
const reports = allow("admin", "reporting");
const writers = allow("admin", "staff");

api.get("/me", (c) => c.json(identity(c.var.actor)));
api.delete("/sessions/current", logout);
api.get("/users", reports, team.users);
api.post("/users", admin, team.createUser);
api.patch("/users/:id", admin, team.updateUser);

api.get("/projects", team.projects);
api.post("/projects", admin, team.createProject);
api.patch("/projects/:id", admin, team.updateProject);
api.get("/projects/:id/members", reports, team.members);
api.put("/projects/:id/members/:user", admin, team.membership);
api.delete("/projects/:id/members/:user", admin, team.membership);

api.get("/entries", (c) => report(c, false));
api.get("/entries/:id", time.showEntry);
api.post("/entries", writers, time.createEntry);
api.patch("/entries/:id", writers, time.updateEntry);
api.delete("/entries/:id", admin, time.deleteEntry);
api.post("/entries/:id/comments", writers, time.createComment);
api.patch("/comments/:id", writers, time.updateComment);
api.delete("/comments/:id", admin, time.deleteComment);

api.get("/closed-months", reports, months);
api.put("/closed-months/:month", admin, closeMonth);
api.get("/export.csv", reports, (c) => report(c, true));

app.route("/api", api);
export default app;
