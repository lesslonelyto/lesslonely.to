import { handleResendWebhook } from "@/lib/resend-webhook"

export async function POST(request: Request) {
  return new Response(null, {
    status: await handleResendWebhook(request, process.env),
  })
}
