import { expect, test } from "bun:test"
import { join } from "node:path"

const app = join(import.meta.dir, "..")

async function start(env: Record<string, string>) {
  const proc = Bun.spawn(["bun", "--no-env-file", "src/main.ts"], {
    cwd: app,
    env: { PATH: process.env.PATH ?? "", HOME: "/nonexistent", ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [error, code] = await Promise.all([
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { error, code }
}

test("refuses to start without real settings", async () => {
  const [missing, example] = await Promise.all([
    start({}),
    start({ BOT_CONFIG_PATH: join(app, "config.example.json") }),
  ])
  expect(missing.code).toBe(1)
  expect(missing.error).toContain("BOT_CONFIG_PATH is required")
  expect(example.code).toBe(1)
  expect(example.error).toContain("Refusing to start on config.example.json")
})
