import type { Metadata } from "next";
import type { ReactNode } from "react";
import { SITE_DESCRIPTION, SITE_NAME } from "../shared/branding.ts";
import { LegacyNavigation, ShownPage } from "../src/SessionBoundary.tsx";
import "../src/style.scss";
import { Telemetry } from "../src/Telemetry.tsx";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: SITE_NAME,
  description: SITE_DESCRIPTION,
  robots: { index: false, follow: false },
  icons: { icon: "/favicon.svg" },
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <LegacyNavigation />
        <ShownPage />
        {process.env.VERCEL_ENV === "preview" && (
          <div className="preview-banner" role="note">
            Préproduction — données fictives · Publications manuelles
          </div>
        )}
        <Telemetry enabled={process.env.VERCEL_ENV === "production"} />
        {children}
      </body>
    </html>
  );
}
