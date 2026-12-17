export interface Period {
  week?: string;
  month?: string;
  from?: string;
  to?: string;
}

export interface DateRange {
  from: string;
  to: string;
}

// Use UTC only for calendar arithmetic. Work dates never change time zones.
export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && isoDay(date) === value;
}

function isoDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

function day(value: string) {
  if (!isDate(value)) throw new Error(`invalid date "${value}", expected YYYY-MM-DD`);
  return new Date(value);
}

export function bounds({ week, month, from, to }: Period): DateRange {
  if (week !== undefined && month === undefined && from === undefined && to === undefined) {
    const monday = day(week);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    const sunday = new Date(monday);
    sunday.setUTCDate(sunday.getUTCDate() + 6);
    if (sunday.getUTCFullYear() > 9999) throw new Error("week ends outside the supported calendar");
    return { from: isoDay(monday), to: isoDay(sunday) };
  }
  if (month !== undefined && week === undefined && from === undefined && to === undefined) {
    const first = month + "-01";
    if (!isDate(first)) throw new Error(`invalid month "${month}", expected YYYY-MM`);
    const last = new Date(first);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    return { from: first, to: isoDay(last) };
  }
  if (from !== undefined && to !== undefined && week === undefined && month === undefined) {
    day(from);
    day(to);
    if (from > to) throw new Error("from must be on or before to");
    return { from, to };
  }
  throw new Error("select one week (YYYY-MM-DD), month (YYYY-MM), or both from and to (YYYY-MM-DD)");
}
