import type { Entry, Month } from "../shared/api.ts";
import { bounds, type DateRange, type Period } from "../shared/period.ts";
import { entries, type Filters } from "./entries.ts";
import { asActor, Problem, requireRow, type Ctx } from "./http.ts";

function dates(period: Period): DateRange {
  try {
    return bounds(period);
  } catch (error) {
    throw new Problem(422, error instanceof Error ? error.message : "Invalid period.");
  }
}

// Reject ambiguous or misspelled parameters instead of widening a report.
export function filters(url: URL, requirePeriod: boolean): Filters {
  const result: Filters = {};
  const period: Period = {};
  const seen = new Set<string>();
  for (const [key, value] of url.searchParams) {
    if (seen.has(key) || !value) throw new Problem(422, `Provide one value for ${key}.`);
    seen.add(key);
    switch (key) {
      case "project_id":
      case "user_id":
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(+value) || +value < 1) {
          throw new Problem(422, `Invalid ${key}.`);
        }
        result[key] = +value;
        break;
      case "month":
      case "week":
      case "from":
      case "to":
        period[key] = value;
        break;
      default:
        throw new Problem(422, `Unsupported filter "${key}".`);
    }
  }
  if (requirePeriod || Object.keys(period).length) result.range = dates(period);
  return result;
}

const header = "entry_id,date,project_id,project,user_id,user,email,minutes,hours,description,comments,closed,created_at,updated_at\n";

function cell(raw: string | number | boolean) {
  let value = String(raw);
  // Quoting delimits CSV fields but doesn't disable spreadsheet formulas.
  if (/^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(value)) value = "'" + value;
  return /[",\r\n]|^\s/u.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
}

export function csvRow(e: Entry) {
  return [
    e.id, e.date, e.project_id, e.project, e.user_id, e.user, e.email, e.minutes,
    (e.minutes / 60).toFixed(2), e.description, JSON.stringify(e.comments ?? []),
    e.closed, e.created_at, e.updated_at,
  ].map(cell).join(",") + "\n";
}

export async function report(c: Ctx, csv: boolean) {
  const query = filters(new URL(c.req.url), csv);
  const rows = entries(c, query);
  // Resolve the first query before sending successful response headers.
  let item = await rows.next();
  const encoder = new TextEncoder();
  let start = true;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (start) controller.enqueue(encoder.encode(csv ? header : "["));
      if (item.done) {
        if (!csv) controller.enqueue(encoder.encode("]\n"));
        controller.close();
        return;
      }
      const line = csv ? csvRow(item.value) : (start ? "" : ",") + JSON.stringify(item.value);
      controller.enqueue(encoder.encode(line));
      start = false;
      item = await rows.next();
    },
    async cancel() {
      await rows.return(undefined);
    },
  });
  if (csv) {
    const { from, to } = query.range!;
    c.header("Content-Disposition", `attachment; filename="timelog-${from}-${to}.csv"`);
  }
  c.header("Content-Type", csv ? "text/csv; charset=utf-8" : "application/json; charset=utf-8");
  return c.body(stream);
}

const monthColumns = "month, closed_by_id, closed_by, closed_at, entries, minutes";

export async function months(c: Ctx) {
  const rows = await asActor(c, `SELECT ${monthColumns} FROM closed_months
    WHERE tenant_id = (SELECT tenant_id FROM actor) ORDER BY month DESC`).all<Month>();
  return c.json(rows.results);
}

export async function closeMonth(c: Ctx) {
  const month = c.req.param("month");
  const { from, to } = dates({ month });
  const row = await asActor(c, `INSERT INTO closed_months (tenant_id, ${monthColumns})
    SELECT a.tenant_id, ?, a.id, a.name, ?, count(e.id), coalesce(sum(e.minutes), 0)
    FROM actor a LEFT JOIN entries e ON e.tenant_id = a.tenant_id AND e.work_date BETWEEN ? AND ?
    GROUP BY a.id RETURNING ${monthColumns}`, month!, new Date().toISOString(), from, to).first<Month>();
  return c.json(await requireRow(c, row), 201);
}
