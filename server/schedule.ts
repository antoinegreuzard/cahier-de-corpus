import type { Store } from "./archive.ts";
const paris = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Paris",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function localParts(date: Date) {
  return Object.fromEntries(
    paris.formatToParts(date).map((p) => [p.type, p.value]),
  );
}
export function localDate(date: Date) {
  const p = localParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}
function shiftDay(date: string, offset: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}
export function dueDate(now: Date) {
  return Number(localParts(now).hour) >= 20
    ? localDate(now)
    : shiftDay(localDate(now), -1);
}
export function nextPublication(now: Date) {
  const day =
    Number(localParts(now).hour) >= 20
      ? shiftDay(localDate(now), 1)
      : localDate(now);
  // At 20:00 Paris the offset is unambiguous, including the DST transition days.
  const candidate = new Date(`${day}T20:00:00Z`);
  const offset = Number(localParts(candidate).hour) - 20;
  return new Date(candidate.getTime() - offset * 3600000).toISOString();
}
export function tick(store: Store, now = new Date()) {
  const date = dueDate(now);
  const last = store.getSetting("lastDailyDate");
  if (!last) {
    store.setSetting("lastDailyDate", date);
    return null;
  }
  if (last >= date) return null;
  return store.publish({ mode: "daily", date, now });
}
