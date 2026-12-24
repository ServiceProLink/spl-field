import type { Metadata } from "next";
import { headers } from "next/headers";
import { Barlow, Inter } from "next/font/google";
import { DemoFeedbackButton } from "@/components/demo-feedback";
import { Shell } from "@/components/shell";
import { hostnameFromHostHeader, isCustomVisualizerHostname } from "@/lib/public-visualizer-host";
import "./globals.css";

const sans = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
});

const display = Barlow({
  subsets: ["latin"],
  weight: ["600", "700", "800"],
  variable: "--font-barlow",
});

export const metadata: Metadata = {
  title: "ServiceProLink",
  description: "Field management for coatings and trade contractors.",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const headerStore = await headers();
  const host = hostnameFromHostHeader(headerStore.get("x-forwarded-host") || headerStore.get("host"));
  // Custom visualizer domains rewrite `/` to `/v/<slug>`, so the browser path stays `/`.
  // Never wrap those hosts in the signed-in or demo ServiceProLink shell.
  const publicVisualizer = isCustomVisualizerHostname(host);
  return (
    <html lang="en" className={`${sans.variable} ${display.variable} h-full`}>
      <body className="min-h-full antialiased">
        {publicVisualizer ? children : <Shell host={host}>{children}</Shell>}
        {publicVisualizer ? null : <DemoFeedbackButton />}
      </body>
    </html>
  );
}
