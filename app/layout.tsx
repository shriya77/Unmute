import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible_Mono, Atkinson_Hyperlegible_Next, Fraunces } from "next/font/google";
import { themeBootScript } from "@/lib/client/theme";
import "./globals.css";

// Atkinson Hyperlegible was designed by the Braille Institute for low-vision
// readers — the right face for an accessibility tool's reading text.
const atkinson = Atkinson_Hyperlegible_Next({ subsets: ["latin"], variable: "--font-atkinson", display: "swap" });
const atkinsonMono = Atkinson_Hyperlegible_Mono({ subsets: ["latin"], variable: "--font-atkinson-mono", display: "swap" });
// Fraunces with its SOFT axis turned up: a rounded, warm serif for headlines only.
const fraunces = Fraunces({ subsets: ["latin"], variable: "--font-fraunces", display: "swap", style: ["normal", "italic"], axes: ["SOFT", "opsz"] });

export const metadata: Metadata = {
  title: "Unmute",
  description: "Be heard clearly, in your own voice. For people with dysarthria, stutters and other speech differences.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#faf5ee" },
    { media: "(prefers-color-scheme: dark)", color: "#14122b" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // data-theme is set by the boot script before React hydrates.
    <html lang="en" className={`${atkinson.variable} ${atkinsonMono.variable} ${fraunces.variable}`} suppressHydrationWarning>
      <head>
        {/* Must run during HTML parse, before first paint. React 19 logs a dev-only
            "script tag" warning for this; it's expected — the script already ran. */}
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
