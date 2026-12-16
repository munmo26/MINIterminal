import type { Metadata } from "next";
import {
  Fira_Code,
  IBM_Plex_Mono,
  IBM_Plex_Sans,
  Inter,
  JetBrains_Mono,
  Plus_Jakarta_Sans,
  Roboto,
  Roboto_Mono,
  Source_Code_Pro,
} from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ibm-plex-sans",
  display: "swap",
});

const roboto = Roboto({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  variable: "--font-roboto",
  display: "swap",
});

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ["latin"],
  variable: "--font-plus-jakarta-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ibm-plex-mono",
  display: "swap",
});

const firaCode = Fira_Code({
  subsets: ["latin"],
  variable: "--font-fira-code",
  display: "swap",
});

const robotoMono = Roboto_Mono({
  subsets: ["latin"],
  variable: "--font-roboto-mono",
  display: "swap",
});

const sourceCodePro = Source_Code_Pro({
  subsets: ["latin"],
  variable: "--font-source-code-pro",
  display: "swap",
});

const fontVars = [
  inter.variable,
  ibmPlexSans.variable,
  roboto.variable,
  plusJakartaSans.variable,
  jetbrainsMono.variable,
  ibmPlexMono.variable,
  firaCode.variable,
  robotoMono.variable,
  sourceCodePro.variable,
].join(" ");

export const metadata: Metadata = {
  title: "SP100 Terminal — Quantitative Fundamentals",
  description: "Multi-pane SEC EDGAR XBRL & NYSE point-in-time quantitative workspace.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${fontVars} dark`}>
      <body className="bg-[#090B0E] text-slate-100 font-sans antialiased selection:bg-amber-500/30 selection:text-amber-200 overflow-hidden">
        {children}
      </body>
    </html>
  );
}