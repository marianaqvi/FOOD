import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FOOD / Sheep habitat control room",
  description: "Direct the two little sheep that live on the reception display",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
