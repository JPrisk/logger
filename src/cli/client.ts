import { mkdir, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { isIPv4 } from "node:net";
import { STATUS_CODES } from "node:http";
import type { Identity, Session } from "../shared/api.ts";
import { clean } from "./format.ts";
import { profilePath, readProfile, saveFile } from "./files.ts";

export const localURL = "http://127.0.0.1:8000";

export function serverURL(raw: string) {
  if (!/^https?:\/\/[^\\/?#@\s]+\/?$/i.test(raw) || !URL.canParse(raw)) {
    throw new Error("server must be an origin such as https://time.example.com");
  }
  const { origin, protocol, hostname } = new URL(raw);
  const local = hostname === "localhost" || hostname === "[::1]" ||
    (isIPv4(hostname) && hostname.startsWith("127."));
  if (protocol !== "https:" && !local) throw new Error("use HTTPS for servers outside localhost");
  return origin;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(`${clean(message)} (HTTP ${status})`);
    this.status = status;
  }
}

async function errorMessage(res: Response, signedIn: boolean) {
  const fallback = STATUS_CODES[res.status] ?? "Unexpected server response";
  if (res.status === 401 && signedIn) return "session expired or revoked, run timelog login";
  if (res.status >= 500 || !res.body) return fallback;
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of res.body) {
    text += decoder.decode(chunk, { stream: true });
    if (text.length > 65_536) return fallback;
  }
  try {
    const { message, errors } = JSON.parse(text);
    const reasons = Object.entries(errors ?? {}).flatMap(([key, values]) =>
      Array.isArray(values) ? values.map(value => key + " " + value) : []);
    return reasons.length ? reasons.sort().join(" ") : String(message || fallback);
  } catch {
    return fallback;
  }
}

interface Credentials { server: string; token: string }

export class Client {
  readonly profile: string;
  readonly file: string;
  private session?: Credentials;

  constructor(profile: string) {
    this.profile = profile;
    this.file = profilePath(profile);
  }

  async login(origin: string, tenant: string, email: string, password: string): Promise<Identity> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    this.session = { server: serverURL(origin), token: "" };
    const result = await this.call<Session>("POST", "/sessions", { tenant, email, password });
    if (typeof result.token !== "string" || !result.token) throw new Error("server returned no token");
    this.session.token = result.token;
    try {
      await saveFile(this.file, JSON.stringify(this.session) + "\n", true);
    } catch (error) {
      await this.call("DELETE", "/sessions/current").catch(() => {});
      throw error;
    }
    return { tenant: result.tenant, user: result.user };
  }

  async logout() {
    try {
      await this.call("DELETE", "/sessions/current");
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) throw error;
    }
    await unlink(this.file);
    this.session = undefined;
  }

  private async request(method: string, path: string, data?: unknown, csv = false) {
    // Environment overrides apply only on login. Never send a saved token to
    // a redirect or to a different origin selected by a later invocation.
    this.session ??= await readProfile(this.file, this.profile);
    const origin = serverURL(this.session.server);
    const headers = new Headers({ Accept: csv ? "text/csv, application/json" : "application/json" });
    if (data !== undefined) headers.set("Content-Type", "application/json");
    if (this.session.token) headers.set("Authorization", "Bearer " + this.session.token);
    let response: Response;
    try {
      response = await fetch(origin + "/api" + path, {
        method, headers, redirect: "manual", signal: AbortSignal.timeout(300_000), body: JSON.stringify(data),
      });
    } catch (error) {
      throw new Error(`contacting ${origin} failed`, { cause: error });
    }
    if (!response.ok) {
      try {
        throw new ApiError(response.status, await errorMessage(response, !!this.session.token));
      } finally {
        await response.body?.cancel().catch(() => {});
      }
    }
    const kind = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (response.status !== 204 && kind !== (csv ? "text/csv" : "application/json")) {
      await response.body?.cancel();
      throw new Error(`expected ${csv ? "CSV" : "JSON"} from the API, received ${kind || "no content type"}`);
    }
    return response;
  }

  async csv(path: string) {
    const response = await this.request("GET", path, undefined, true);
    if (!response.body) throw new Error("empty CSV response");
    return response.body;
  }

  async call<T = void>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.request(method, path, body);
    if (res.status === 204) return undefined as T;
    try {
      return await res.json() as T;
    } catch {
      throw new Error("invalid JSON response from the API");
    }
  }

  get<T>(path: string) {
    return this.call<T>("GET", path);
  }
}
