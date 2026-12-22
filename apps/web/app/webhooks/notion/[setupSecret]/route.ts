import { handleNotionSubscription } from "@/lib/notion-subscription"

export async function POST(
  request: Request,
  { params }: { params: Promise<{ setupSecret: string }> }
) {
  const { setupSecret } = await params
  return handleNotionSubscription(request, setupSecret, process.env)
}
