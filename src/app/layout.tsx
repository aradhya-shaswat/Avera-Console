import type { Metadata } from "next";
import { Poppins, Red_Hat_Mono } from "next/font/google";
import { RouteWarmer } from "@/components/layout/route-warmer";
import "./globals.css";

const poppins = Poppins({
  weight: ["300", "400", "500", "600", "700"],
  subsets: ["latin"],
  variable: "--font-poppins",
  display: "swap",
});

const redHatMono = Red_Hat_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "AVERA Console",
  description: "Open-source physiological monitoring console.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${poppins.variable} ${redHatMono.variable} h-full`}
      suppressHydrationWarning
    >
      <body className="h-full bg-background text-foreground antialiased font-sans">
        <RouteWarmer />
        {children}
      </body>
    </html>
  );
}
