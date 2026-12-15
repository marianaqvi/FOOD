import type { Metadata, Viewport } from "next";
import Install from "@/components/world/Install";
import "./globals.css";

export const metadata: Metadata = {
  title: "FOOD / Mallow World",
  description: "Introduce yourself to the little community that lives on the office wall",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Mallows", statusBarStyle: "default" },
  icons: { apple: "/icons/apple-touch-icon.png", icon: "/icons/icon-192.png" },
};
export const viewport: Viewport = { themeColor: "#121212" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Install />
      </body>
    </html>
  );
}
