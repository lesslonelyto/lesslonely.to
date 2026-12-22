import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { getInvolvedLinks } from "@/lib/get-involved"
import {
  LinkBackwardIcon,
  NoteEditIcon,
  WhatsappIcon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import type { Metadata } from "next"
import Link from "next/link"
import { redirect } from "next/navigation"

// Links come from runtime settings, so they can change without a rebuild.
export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "Get involved · One Less Lonely Winter",
  description:
    "Start a gathering, list one you already run, or lend a hand this winter.",
}

export default function JoinPage() {
  const { formUrl, chatUrl, isTestChat } = getInvolvedLinks()
  if (!chatUrl) redirect(formUrl)

  return (
    <main className="flex w-full max-w-xl flex-col gap-5">
      <Button
        variant="ghost"
        nativeButton={false}
        role="link"
        className="self-start"
        render={<Link href="/" />}
      >
        <HugeiconsIcon
          icon={LinkBackwardIcon}
          data-icon="inline-start"
          aria-hidden="true"
        />
        Back to events
      </Button>
      <div className="flex flex-col gap-2">
        <h2 className="font-heading text-xl font-semibold">Get involved</h2>
        <p className="text-foreground/80">
          We&rsquo;re a collective of GTA hosts helping people connect and find
          community this winter. You can start a new gathering, list one you
          already run, or support others.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>
            <h3>Chat with Courage</h3>
          </CardTitle>
          <CardDescription>
            Courage is our WhatsApp bot. It asks a few quick questions, shows
            you your answers, and sends them to our organizers once you say yes.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col items-start gap-3">
          <Button
            size="lg"
            nativeButton={false}
            role="link"
            render={<a href={chatUrl} target="_blank" rel="noreferrer" />}
          >
            <HugeiconsIcon
              icon={WhatsappIcon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Chat on WhatsApp
          </Button>
          {isTestChat && (
            <p className="text-muted-foreground">
              Test version: when WhatsApp asks where to send the message, pick
              the Courage test group.
            </p>
          )}
        </CardContent>
        <CardFooter className="flex-wrap gap-x-3 gap-y-2 border-t">
          <p className="text-muted-foreground">Not on WhatsApp?</p>
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            role="link"
            render={<a href={formUrl} target="_blank" rel="noreferrer" />}
          >
            <HugeiconsIcon
              icon={NoteEditIcon}
              data-icon="inline-start"
              aria-hidden="true"
            />
            Use the form
          </Button>
        </CardFooter>
      </Card>
      <p className="px-1 text-sm text-foreground/80">
        Either way, an organizer reviews what you share and replies within a
        week.
      </p>
    </main>
  )
}
