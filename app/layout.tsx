import type { Metadata } from "next";
import type { ReactNode } from "react";
import { LegacyNavigation } from "../src/SessionBoundary.tsx";
import "../src/style.scss";
import { Telemetry } from "../src/Telemetry.tsx";
export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Lettre Maria — Carnet de recherche",
  description: "Les archives privées de la recherche sur la lettre Maria.",
  robots: { index: false, follow: false },
  icons: { icon: "/favicon.svg" },
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <LegacyNavigation />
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
