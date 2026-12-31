import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import { Geist } from "next/font/google";
import { Shell } from "@/components/Shell";
import { PwaManager } from "@/components/PwaManager";
import "./globals.css";

const sans = Geist({ subsets: ["latin"], variable: "--font-geist" });

export const metadata: Metadata = {
  title: "DealSteward",
  description: "Pipeline, contracts, listing packs, and client messages for Florida brokerages.",
  // Installable app (only when DEALSTEWARD_PWA=1 on the web server).
  ...(process.env.DEALSTEWARD_PWA === "1"
    ? {
        manifest: "/manifest.webmanifest",
        appleWebApp: { capable: true, title: "DealSteward", statusBarStyle: "default" as const },
        icons: { apple: "/icons/apple-touch-icon.png" },
      }
    : {}),
};

export function generateViewport(): Viewport {
  return process.env.DEALSTEWARD_PWA === "1" ? { themeColor: "#0f6e62", viewportFit: "cover" } : {};
}

// Render per request so DEALSTEWARD_PWA is read at runtime on Fly, not frozen at build time.
export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en" className={`${sans.variable} h-full`} suppressHydrationWarning>
      <body className="min-h-full antialiased">
        <script dangerouslySetInnerHTML={{ __html: "try{var m=localStorage.getItem('dealsteward-theme')||'system';var d=m==='dark'||(m==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){}" }} />
        <Shell>{children}</Shell>
        <PwaManager />
      </body>
    </html>
  );
}
