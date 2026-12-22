import { handleInvitationEvent } from "@/lib/invitations"

export function POST(request: Request) {
  return handleInvitationEvent(request, process.env)
}
