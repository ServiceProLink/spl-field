import type { Metadata } from "next";
import { Manrope } from "next/font/google";
import { DemoFeedbackButton } from "@/components/demo-feedback";
import { Shell } from "@/components/shell";
import "./globals.css";

const sans = Manrope({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-manrope",
});

export const metadata: Metadata = {
  title: "ServiceProLink",
  description: "Field management for coatings and trade contractors.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} h-full`}>
      <body className="min-h-full antialiased">
        <Shell>{children}</Shell>
        <DemoFeedbackButton />
      </body>
    </html>
  );
}
