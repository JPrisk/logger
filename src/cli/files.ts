import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, rename, unlink, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";

export function profilePath(name: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name)) {
    throw new Error("profile must start with a letter or number and contain 1–64 letters, numbers, underscores or hyphens");
  }
  const base = process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
    : process.platform === "win32" ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
    : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(process.env.TIMELOG_CONFIG_DIR || join(base, "timelog"), name + ".json");
}

export async function readProfile(file: string, profile: string) {
  let handle: FileHandle;
  try {
    if (!(await lstat(file)).isFile()) throw new Error("expected a regular file for the login profile");
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(`no login for profile "${profile}", run timelog login --help`);
    }
    throw error;
  }
  try {
    if (!(await handle.stat()).isFile()) throw new Error("expected a regular file for the login profile");
    const body = await handle.readFile("utf8");
    const data = JSON.parse(body) as Record<string, unknown> | null;
    if (typeof data?.server === "string" && typeof data.token === "string" && data.token) {
      return { server: data.server, token: data.token };
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  } finally {
    await handle.close();
  }
  throw new Error("invalid profile, run timelog login again");
}

// Publish only a complete file. link() creates the destination exclusively, so
// a competing writer cannot lose their file between a check and a rename.
export async function saveFile(file: string, data: string | ReadableStream<Uint8Array>, replace: boolean) {
  const tmp = join(dirname(file), ".timelog-" + randomUUID());
  const handle = await open(tmp, "wx", 0o600);
  try {
    if (typeof data === "string") await handle.writeFile(data);
    else await pipeline(data, handle.createWriteStream());
    await handle.close();
    if (replace) await rename(tmp, file);
    else await link(tmp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`"${file}" already exists, choose another file or use --force`);
    }
    throw error;
  } finally {
    await handle.close();
    await unlink(tmp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
