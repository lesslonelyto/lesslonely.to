import assert from "node:assert/strict"
import test from "node:test"
import { getInvolvedLinks } from "./get-involved.ts"

const text =
  "Courage%2C%20I'd%20like%20to%20get%20involved%20with%20Less%20Lonely"

test("stays on the form until a chat number is set", () => {
  for (const number of [undefined, "", " ", "soon"]) {
    assert.deepEqual(getInvolvedLinks({ COURAGE_WHATSAPP_NUMBER: number }), {
      formUrl: "https://tally.so/r/o9bVDx",
      chatUrl: null,
      isTestChat: false,
    })
  }
})

test("opens a chat with the number and a first message", () => {
  const links = getInvolvedLinks({
    COURAGE_WHATSAPP_NUMBER: "+1 (555) 010-0199",
    GET_INVOLVED_FORM_URL: "https://tally.so/r/example",
  })
  assert.deepEqual(links, {
    formUrl: "https://tally.so/r/example",
    chatUrl: `https://wa.me/15550100199?text=${text}`,
    isTestChat: false,
  })
})

test("lets a tester pick the chat", () => {
  const links = getInvolvedLinks({ COURAGE_WHATSAPP_NUMBER: "test" })
  assert.equal(links.chatUrl, `https://wa.me/?text=${text}`)
  assert.equal(links.isTestChat, true)
})
