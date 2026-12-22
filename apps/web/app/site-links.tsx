import { Button } from "@/components/ui/button"
import Link from "next/link"

// `/newsletter`, `/join`, and `/donate` are redirects to external services
// (see `redirects()` in next.config.mjs), so they use plain anchors and open in
// a new tab, keeping the calendar open behind them.
const footerLinks = [
  { href: "/newsletter", label: "Newsletter", external: true },
  { href: "/join", label: "Get involved", external: true },
  { href: "/donate", label: "Donate", external: true },
  { href: "/hosts", label: "All hosts", external: false },
] as const

export function SiteCallsToAction() {
  return (
    <nav
      aria-label="Stay connected"
      className="flex w-full max-w-xl flex-wrap items-center gap-2"
    >
      <Button
        size="lg"
        nativeButton={false}
        role="link"
        className="font-heading font-medium"
        render={<a href="/newsletter" target="_blank" rel="noopener" />}
      >
        Get the weekly newsletter
      </Button>
      <Button
        variant="outline"
        size="lg"
        nativeButton={false}
        role="link"
        className="bg-card/85 font-heading font-medium backdrop-blur-sm hover:bg-card"
        render={<a href="/join" target="_blank" rel="noopener" />}
      >
        Get involved
      </Button>
    </nav>
  )
}

export function SiteFooter() {
  return (
    <footer className="mb-4 w-full max-w-xl border-t border-foreground/15 pt-4">
      <nav aria-label="Site links">
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {footerLinks.map(({ href, label, external }) => {
            const className =
              "rounded-sm font-medium text-foreground/80 underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
            return (
              <li key={href}>
                {external ? (
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener"
                    className={className}
                  >
                    {label}
                  </a>
                ) : (
                  <Link href={href} className={className}>
                    {label}
                  </Link>
                )}
              </li>
            )
          })}
        </ul>
      </nav>
    </footer>
  )
}
