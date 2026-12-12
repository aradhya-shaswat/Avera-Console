import type { Metadata } from "next";
import { Poppins, Red_Hat_Mono } from "next/font/google";
import { ThemeSync } from "@/components/layout/theme-sync";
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
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `try{if(localStorage.getItem("avera_theme")==="dark"){document.documentElement.classList.add("dark");}}catch(e){}`,
          }}
        />
      </head>
      <body className="h-full bg-background text-foreground antialiased font-sans">
        <ThemeSync />
        {children}
      </body>
    </html>
  );
}
