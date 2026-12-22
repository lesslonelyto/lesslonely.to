import { handleNotionWebhookEvent } from "@/lib/notion-webhook"

export async function POST(
  request: Request,
  { params }: { params: Promise<{ setupSecret: string }> }
) {
  const { setupSecret } = await params
  return handleNotionWebhookEvent(request, setupSecret, process.env)
}
