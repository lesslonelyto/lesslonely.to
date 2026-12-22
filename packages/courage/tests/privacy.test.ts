import { expect, test } from "bun:test"
import { join } from "node:path"

const ROOT = join(import.meta.dir, "../../..")
const LOCAL_OR_EXAMPLE_IP =
  /^(?:0\.|10\.|127\.|169\.254\.|172\.|192\.168\.|203\.0\.113\.)/

/** Made-up numbers use the 555 exchange and made-up groups are padded with zeros. */
function findPrivateDetails(text: string, checkAddresses: boolean): string[] {
  const all = (re: RegExp) => [...text.matchAll(re)].map((match) => match[1]!)
  return [
    ...all(/\b(\d{10,15})(?:@(?:c\.us|s\.whatsapp\.net))/g).filter(
      (phone) => !/^1\d{3}555\d{4}$/.test(phone)
    ),
    ...all(/\b(\d{15,20})@g\.us/g).filter((id) => !id.includes("00000000")),
    ...(checkAddresses
      ? all(/\b((?:\d{1,3}\.){3}\d{1,3})\b/g).filter(
          (ip) => !LOCAL_OR_EXAMPLE_IP.test(ip)
        )
      : []),
  ]
}

test("finds real-looking details and accepts made-up ones", () => {
  const phone = `${"4479460"}00123`
  expect(findPrivateDetails(`${phone}@c.us`, false)).toEqual([phone])
  expect(
    findPrivateDetails(`${"12036"}3123456789012@g.us`, false)
  ).toHaveLength(1)
  expect(findPrivateDetails(`ssh me@${"8.8"}.4.4`, true)).toHaveLength(1)
  expect(
    findPrivateDetails(
      "14165550100@s.whatsapp.net 120363000000000001@g.us 127.0.0.1",
      true
    )
  ).toEqual([])
})

test("the bot's files contain no real phone numbers, group IDs or server addresses", async () => {
  const problems: string[] = []
  let checked = 0
  for (const dir of [
    "apps/courage",
    "packages/courage",
    "packages/agent-core",
    "packages/agent-whatsapp",
    "packages/agent-pr-worker",
  ]) {
    const files = new Bun.Glob("**/*.{ts,md,json,yml,example}")
    for await (const path of files.scan({ cwd: join(ROOT, dir), dot: true })) {
      // config.json is each person's own settings, ignored by Git.
      if (/node_modules|^data\/|^config\.json$/.test(path)) continue
      checked += 1
      const text = await Bun.file(join(ROOT, dir, path)).text()
      // Code contains IP ranges on purpose, so only look for addresses in docs and settings.
      if (findPrivateDetails(text, !path.endsWith(".ts")).length > 0)
        problems.push(`${dir}/${path}`)
    }
  }
  expect(checked).toBeGreaterThan(50)
  expect(problems).toEqual([])
})
