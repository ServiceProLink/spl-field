import type { Metadata } from "next";
import { Barlow, Inter } from "next/font/google";
import { Shell } from "@/components/Shell";
import "./globals.css";

const sans = Inter({ subsets: ["latin"], variable: "--font-inter" });
const display = Barlow({ subsets: ["latin"], weight: ["600", "700", "800"], variable: "--font-barlow" });

export const metadata: Metadata = {
  title: "DealSteward",
  description: "Pipeline, contracts, listing packs, and client messages for Florida brokerages.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable} h-full`}>
      <body className="min-h-full antialiased">
        <Shell>{children}</Shell>
      </body>
    </html>
  );
}
