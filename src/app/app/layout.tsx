/**
 * The frame for the phone app at /app: what the phone needs to treat the page as an app once it is added to
 * the home screen (a name, an icon, no browser bars, a black status bar).
 */

import type { Metadata, Viewport } from "next";

export const metadata: Metadata = {
  title: "Takeover",
  description: "Updates, clients and chat for the Takeover team.",
  manifest: "/app.webmanifest",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "Takeover", statusBarStyle: "black-translucent" },
  icons: { icon: "/app-icons/icon-192.png", apple: "/app-icons/icon-180.png" },
};

export const viewport: Viewport = { themeColor: "#000000", width: "device-width", initialScale: 1, maximumScale: 1, viewportFit: "cover" };

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
