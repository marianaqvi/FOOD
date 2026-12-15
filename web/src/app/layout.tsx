import type { Metadata, Viewport } from "next";
import Install from "@/components/world/Install";
import "./globals.css";

export const metadata: Metadata = {
  title: "FOOD FARM",
  description: "A little world inside FOOD",
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "FOOD FARM", statusBarStyle: "black-translucent" },
  icons: { apple: "/icons/apple-touch-icon.png", icon: "/icons/icon-192.png" },
};
export const viewport: Viewport = { themeColor: "#0B0D0A" };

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
