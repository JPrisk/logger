import type { Entry, Identity, User } from "../shared/api.ts";

export function clean(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, " ");
}

export function brief(value: string, width: number) {
  const chars = [...clean(value)];
  return chars.length > width ? chars.slice(0, width - 1).join("") + "…" : chars.join("");
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function timestamp(iso: string) {
  const d = new Date(iso);
  return `${localDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function positiveId(value: string) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(+value) || +value < 1) {
    throw new Error(`expected a positive numeric ID, got "${clean(value)}"`);
  }
  return +value;
}

export function duration(minutes: number) {
  if (minutes < 60) return minutes + "m";
  return Math.floor(minutes / 60) + "h" + (minutes % 60 ? pad(minutes % 60) + "m" : "");
}

const seconds: Record<string, number> = {
  h: 3600, m: 60, s: 1, ms: 0.001, us: 1e-6, "µs": 1e-6, "μs": 1e-6, ns: 1e-9,
};

export function parseDuration(value: string) {
  const raw = value.replace(/^\+/, "");
  let minutes = Number.NaN;
  if (/^\d+$/.test(raw)) {
    minutes = Number(raw);
  } else {
    const parts = /(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/gy;
    let length = 0;
    let nanos = 0;
    for (const [group, amount, unit] of raw.matchAll(parts)) {
      length += group.length;
      nanos += Math.round(Number(amount) * seconds[unit!]! * 1e9);
    }
    if (length === raw.length) minutes = nanos / 60e9;
  }
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    throw new Error("duration must be 1 to 1440 whole minutes, e.g. 90, 45m or 1h30m");
  }
  return minutes;
}

type Row = (string | number)[];
export function table(headers: string[], rows: Row[], empty: string) {
  if (!rows.length) return empty;
  const data = [headers, ...rows].map(row => row.map(x => clean(String(x))));
  const widths = headers.map(() => 0);
  for (const row of data) {
    row.forEach((s, i) => { widths[i] = Math.max(widths[i]!, [...s].length); });
  }
  return data.map(row => row.map((s, i) => s + " ".repeat(widths[i]! - [...s].length))
    .join("   ").trimEnd()).join("\n");
}

export function showIdentity(me: Identity, profile: string) {
  const { name, email, role } = me.user;
  return clean(`${name} <${email}>  ·  ${role}  ·  ${me.tenant}  ·  profile ${profile}`);
}

export function showUsers(users: User[]) {
  return table(["ID", "NAME", "EMAIL", "ROLE", "STATUS"],
    users.map(u => [u.id, u.name, u.email, u.role, u.active ? "Active" : "Disabled"]), "No users found.");
}

export function showEntry(e: Entry) {
  const lines = [
    `Entry #${e.id}  ·  ${e.date}  ·  ${duration(e.minutes)}  ·  ${e.closed ? "Closed" : "Open"}`,
    `Project  ${e.project} (#${e.project_id})`,
    `User     ${e.user} (#${e.user_id})`,
  ];
  if (e.description) lines.push("Work     " + e.description);
  if (e.comments?.length) {
    lines.push("", "Comments");
    for (const n of e.comments) {
      lines.push(`  #${n.id}  ${n.author}  ·  ${timestamp(n.created_at)}`, "       " + n.text);
    }
  }
  return lines.map(clean).join("\n");
}

export function countLabel(count: number) {
  return `${count} ${count === 1 ? "entry" : "entries"}`;
}

export function showEntries(entries: Entry[]) {
  const listing = table(["ID", "DATE", "TIME", "PROJECT", "USER", "STATUS", "DESCRIPTION"],
    entries.map(e => [e.id, e.date, duration(e.minutes), brief(e.project, 26), brief(e.user, 20),
      e.closed ? "Closed" : "Open", brief(e.description, 44)]),
    "No time entries found.");
  const total = entries.reduce((n, e) => n + e.minutes, 0);
  return entries.length ? `${listing}\n\nTotal  ${duration(total)}  ·  ${countLabel(entries.length)}` : listing;
}
