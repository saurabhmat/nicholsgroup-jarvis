import type { Metadata } from "next";
import { Geist_Mono, Newsreader, Public_Sans } from "next/font/google";
import { PACKAGE_ID } from "@nichols/core";
import { readClientEnvFromProcess } from "@nichols/core/env/client";
import "./env-check";
import "./globals.css";
import { THEME_INIT } from "@nichols/ui";
import { BRAND } from "@/lib/brand";

// next/font downloads these at build time and self-hosts them; browsers make no requests to Google.
// The CSS variables are read by the theme in @nichols/ui (--body-font, --heading-font, --mono-font). T-303.
const publicSans = Public_Sans({
  variable: "--font-public-sans",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

// Italic too: the accent word of a page title is set in the heading face's italic.
const newsreader = Newsreader({
  variable: "--font-newsreader",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600"],
  style: ["normal", "italic"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// The public app URL (NEXT_PUBLIC_APP_URL) resolves relative metadata URLs. It is read literally, so Next.js inlines it at
// build time: that is also the client-bundle test's positive control (tests/bundle).
const appUrl = readClientEnvFromProcess().NEXT_PUBLIC_APP_URL;

export const metadata: Metadata = {
  ...(appUrl && URL.canParse(appUrl) ? { metadataBase: new URL(appUrl) } : {}),
  title: `${BRAND.wordmark} · ${BRAND.product}`,
  description: "Executive portal",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${publicSans.variable} ${newsreader.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body className="min-h-full flex flex-col" data-core={PACKAGE_ID}>{children}</body>
    </html>
  );
}
