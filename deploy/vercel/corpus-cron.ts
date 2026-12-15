import { timingSafeEqual } from "node:crypto";
import { localDate, nextPublication } from "../../server/schedule.ts";

export function dailyCorpusTimes(now: Date) {
  const day = localDate(now);
  const publication = nextPublication(new Date(`${day}T12:00:00Z`));
  const reception = new Date(Date.parse(publication) - 30 * 60_000);
  return [reception.toISOString(), publication];
}

export async function startDailyCorpus(
  request: Request,
  secret: string | undefined,
  start: (at: string) => Promise<unknown>,
  now = new Date(),
) {
  const headers = { "Cache-Control": "private, no-store" };
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret || ""}`);
  if (
    !secret ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return new Response(null, { status: 401, headers });
  try {
    await Promise.all(dailyCorpusTimes(now).map(start));
    return new Response(null, { status: 202, headers });
  } catch {
    console.error("VERCEL_CORPUS_CRON_FAILED");
    return new Response(null, { status: 503, headers });
  }
}
