import type { Metadata } from "next"
import { Nunito_Sans, Outfit } from "next/font/google"
import { ThemeProvider } from "next-themes"

import "./globals.css"
import Image from "next/image"
import { SiteCallsToAction, SiteFooter } from "./site-links"
import { WinterBackground } from "./winter-background"
import Link from "next/link"

const sans = Nunito_Sans({ subsets: ["latin"], variable: "--font-sans" })
const heading = Outfit({ subsets: ["latin"], variable: "--font-heading" })

const siteTitle = "One Less Lonely Winter"
const siteDescription =
  "25+ free events running across the GTA, to help you get through the coldest months of the year."

export const metadata: Metadata = {
  title: siteTitle,
  description: siteDescription,
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html
      lang="en-CA"
      suppressHydrationWarning
      className={`${sans.variable} ${heading.variable} antialiased`}
    >
      <body className="isolate">
        <ThemeProvider
          attribute="class"
          storageKey="lesslonely-theme"
          // enableSystem
          defaultTheme="light"
        >
          <div className="flex flex-col items-center gap-6 p-4">
            <Link href="/" className="mt-4 sm:mt-6 md:mt-10">
              <header className="flex w-full max-w-xl items-center gap-4">
                <Image
                  src="/logo.svg"
                  alt="One Less Lonely Winter"
                  width={70}
                  height={70}
                  className="rounded-xl object-fill"
                />
                <div>
                  <h1 className="font-heading text-2xl font-semibold">
                    {siteTitle}
                  </h1>
                  <p className="text-sm text-foreground/80">
                    {siteDescription}
                  </p>
                </div>
              </header>
            </Link>
            <SiteCallsToAction />
            {children}
            <SiteFooter />
          </div>
          <WinterBackground />
        </ThemeProvider>
      </body>
    </html>
  )
}
