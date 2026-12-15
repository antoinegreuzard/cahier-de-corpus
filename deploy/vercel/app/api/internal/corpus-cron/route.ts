import { start } from "workflow/api";
import { startDailyCorpus } from "../../../../corpus-cron.ts";
import { corpusWorkflow } from "../../../../corpus-workflow.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return startDailyCorpus(request, process.env.CRON_SECRET, (at) =>
    start(corpusWorkflow, [at]),
  );
}
