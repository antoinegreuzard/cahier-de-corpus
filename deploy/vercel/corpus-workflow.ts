import { sleep } from "workflow";

async function tickCorpus() {
  "use step";
  const { getVercelRuntime } = await import("./runtime.ts");
  const { corpusWake } = await import("./corpus-cron.ts");
  try {
    const runtime = await getVercelRuntime();
    const more = await runtime.tick();
    return {
      more,
      pendingAt: more ? null : corpusWake(await runtime.pendingAt()),
    };
  } catch {
    console.error("VERCEL_CORPUS_TICK_FAILED");
    throw new Error("VERCEL_CORPUS_TICK_FAILED");
  }
}

async function continueCorpus(at: string | null) {
  "use step";
  const { start } = await import("workflow/api");
  await start(corpusWorkflow, [at]);
}

export async function corpusWorkflow(at: string | null) {
  "use workflow";
  let wakeAt = at;
  console.info("VERCEL_CORPUS_WORKFLOW_STARTED");
  // Keep the durable event log bounded across large inventories.
  for (let step = 0; step < 80; step++) {
    if (wakeAt && Date.parse(wakeAt) > Date.now())
      await sleep(new Date(wakeAt));
    const { more, pendingAt } = await tickCorpus();
    if (more) wakeAt = null;
    else {
      if (!pendingAt) return;
      // Another execution can finish or release its claim between requests.
      wakeAt = new Date(
        Math.max(Date.parse(pendingAt), Date.now() + 1000),
      ).toISOString();
    }
  }
  await continueCorpus(wakeAt);
}
