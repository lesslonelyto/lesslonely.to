const DEFAULT_FORM_URL = "https://tally.so/r/o9bVDx"
const OPENING_MESSAGE = "Courage, I'd like to get involved with Less Lonely"

/**
 * Where `/join` sends people. `COURAGE_WHATSAPP_NUMBER` turns the chat on; without it `/join` goes straight to
 * the form. The value `test` opens WhatsApp's own chat picker instead of a number.
 */
export function getInvolvedLinks(
  env: Readonly<Record<string, string | undefined>> = process.env
): { formUrl: string; chatUrl: string | null; isTestChat: boolean } {
  const formUrl = env.GET_INVOLVED_FORM_URL?.trim() || DEFAULT_FORM_URL
  const number = env.COURAGE_WHATSAPP_NUMBER?.trim() ?? ""
  const isTestChat = number === "test"
  const digits = number.replace(/\D/g, "")
  const hasNumber = digits.length >= 8 && digits.length <= 15

  return {
    formUrl,
    chatUrl:
      isTestChat || hasNumber
        ? `https://wa.me/${isTestChat ? "" : digits}?text=${encodeURIComponent(OPENING_MESSAGE)}`
        : null,
    isTestChat,
  }
}
