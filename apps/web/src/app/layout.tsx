import type { Metadata } from "next";
import { Barlow, Inter } from "next/font/google";
import { DemoFeedbackButton } from "@/components/demo-feedback";
import { Shell } from "@/components/shell";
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

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${display.variable} h-full`}>
      <body className="min-h-full antialiased">
        <Shell>{children}</Shell>
        <DemoFeedbackButton />
      </body>
    </html>
  );
}
