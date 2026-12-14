import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "FOOD / Mallow World",
  description: "Introduce yourself to the little community that lives on the reception wall",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
