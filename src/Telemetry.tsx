"use client";
import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { useEffect, useState } from "react";
import {
  PUBLIC_ORIGIN,
  telemetryEvent,
  telemetryUrl,
} from "../shared/telemetry.ts";

export function Telemetry({ enabled }: { enabled: boolean }) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const referrer = document.referrer;
    const safeReferrer = !referrer || telemetryUrl(referrer) === referrer;
    setActive(enabled && location.origin === PUBLIC_ORIGIN && safeReferrer);
  }, [enabled]);
  if (!active) return null;
  return (
    <>
      <Analytics
        mode="production"
        debug={false}
        beforeSend={telemetryEvent}
        scriptSrc="/_vercel/insights/script.js"
        endpoint="/_vercel/insights"
        viewEndpoint="/_vercel/insights/view"
        eventEndpoint="/_vercel/insights/event"
        sessionEndpoint="/_vercel/insights/session"
      />
      <SpeedInsights
        debug={false}
        sampleRate={1}
        beforeSend={telemetryEvent}
        scriptSrc="/_vercel/speed-insights/script.js"
        endpoint="/_vercel/speed-insights/vitals"
      />
    </>
  );
}
