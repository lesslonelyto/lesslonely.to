import { describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
} from "@earendil-works/pi-ai"
import { openBunSqliteDatabase } from "@agent-engine/core"
import {
  buildSanitizedSubprocessEnv,
  createPiDurableCodingRunner,
  getBlockedBashCommand,
  isPathInsideWorktree,
  runSubprocess,
  WorktreePrWorker,
  type PrJobRecord,
} from "../src/index.ts"

async function initTempGitRepo(): Promise<{
  repoDir: string
  worktreesDir: string
  dbPath: string
  cleanup: () => void
}> {
  const root = mkdtempSync(join(tmpdir(), "agent-engine-pr-worker-"))
  const repoDir = join(root, "repo")
  const worktreesDir = join(root, "worktrees")
  const dbPath = join(root, "worker.sqlite")
  await Bun.$`mkdir -p ${repoDir}`.quiet()

  const gitEnv = {
    ...buildSanitizedSubprocessEnv(),
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  }
  await runSubprocess(["git", "init", "-b", "main"], {
    cwd: repoDir,
    env: gitEnv,
  })
  writeFileSync(join(repoDir, "README.md"), "# Demo Repo\n")
  await runSubprocess(["git", "add", "."], { cwd: repoDir, env: gitEnv })
  await runSubprocess(["git", "commit", "-m", "initial"], {
    cwd: repoDir,
    env: gitEnv,
  })

  return {
    repoDir,
    worktreesDir,
    dbPath,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

describe("@agent-engine/pr-worker", () => {
  test("ignores Git settings inherited from a hook, so it never touches the calling repository", () => {
    const before = {
      dir: process.env.GIT_DIR,
      index: process.env.GIT_INDEX_FILE,
    }
    process.env.GIT_DIR = "/somewhere/else/.git"
    process.env.GIT_INDEX_FILE = "/somewhere/else/.git/index"
    try {
      for (const env of [
        buildSanitizedSubprocessEnv(),
        buildSanitizedSubprocessEnv({ allowGitHubToken: true }),
      ]) {
        expect(env.GIT_DIR).toBeUndefined()
        expect(env.GIT_INDEX_FILE).toBeUndefined()
      }
    } finally {
      if (before.dir === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = before.dir
      if (before.index === undefined) delete process.env.GIT_INDEX_FILE
      else process.env.GIT_INDEX_FILE = before.index
    }
  })

  test("refuses draft_pr mode targeting main/master by default", async () => {
    const tmp = await initTempGitRepo()
    try {
      const db = await openBunSqliteDatabase(tmp.dbPath)
      await expect(
        WorktreePrWorker.open({
          db,
          repoPath: tmp.repoDir,
          worktreesDir: tmp.worktreesDir,
          mode: "draft_pr",
          baseBranch: "main",
        })
      ).rejects.toThrow(/Refusing draft_pr mode targeting 'main'/)
      await db.close()
    } finally {
      tmp.cleanup()
    }
  })

  test("dry_run runs agent + verification in isolated worktree, commits locally, never touches main checkout, and cleans up worktree", async () => {
    const tmp = await initTempGitRepo()
    const finished: PrJobRecord[] = []
    try {
      const db = await openBunSqliteDatabase(tmp.dbPath)
      const worker = await WorktreePrWorker.open({
        db,
        repoPath: tmp.repoDir,
        worktreesDir: tmp.worktreesDir,
        mode: "dry_run",
        baseBranch: "staging", // does not exist -> falls back to HEAD in dry_run only
        verifyCommand: [
          "bun",
          "-e",
          "const fs = require('node:fs'); if (!fs.existsSync('FEATURE.txt')) process.exit(1); console.log('verified');",
        ],
        agentRunner: async ({ worktreePath, job }) => {
          writeFileSync(
            join(worktreePath, "FEATURE.txt"),
            `Implemented: ${job.title}\n`
          )
          return { summary: "Created FEATURE.txt in isolated worktree" }
        },
        onJobFinished: async (job) => {
          finished.push(job)
        },
      })

      const queued = await worker.enqueue(
        {
          title: "Add Esc shortcut to event modal",
          instructions: "Close modal when Escape is pressed",
          requestedBy: "Robin",
          sourceId: "page-123",
          sourceUrl: "https://app.notion.com/p/demo",
        },
        { startBackground: false }
      )
      expect(queued.status).toBe("queued")
      expect(
        queued.branchName.startsWith("courage/add-esc-shortcut-to-event-modal-")
      ).toBe(true)

      await worker.drainQueue()

      expect(finished.length).toBe(1)
      const done = finished[0]!
      expect(done.status).toBe("completed")
      expect(done.verificationPassed).toBe(true)
      expect(done.diffStat).toContain("FEATURE.txt")
      expect(done.prUrl).toBeNull() // dry_run never pushes or opens a PR

      // Main checkout is completely untouched (no FEATURE.txt on main!)
      expect(existsSync(join(tmp.repoDir, "FEATURE.txt"))).toBe(false)
      expect(readFileSync(join(tmp.repoDir, "README.md"), "utf8")).toBe(
        "# Demo Repo\n"
      )

      // Temporary worktree directory was cleaned up after completion
      expect(existsSync(join(tmp.worktreesDir, queued.id))).toBe(false)

      // Local courage/* branch exists with the verified commit for inspection
      const showRes = await runSubprocess(
        ["git", "show", `${done.branchName}:FEATURE.txt`],
        { cwd: tmp.repoDir }
      )
      expect(showRes.exitCode).toBe(0)
      expect(showRes.stdout).toContain("Add Esc shortcut to event modal")

      await db.close()
    } finally {
      tmp.cleanup()
    }
  })

  test("marks job failed when verification fails and recovers jobs stranded in running on restart", async () => {
    const tmp = await initTempGitRepo()
    try {
      const db = await openBunSqliteDatabase(tmp.dbPath)
      const worker = await WorktreePrWorker.open({
        db,
        repoPath: tmp.repoDir,
        worktreesDir: tmp.worktreesDir,
        mode: "dry_run",
        verifyCommand: [
          "bun",
          "-e",
          "console.error('lint failed: ntn_supersecret12345678901234567890'); process.exit(1)",
        ],
        knownSecrets: ["ntn_supersecret12345678901234567890"],
      })

      const job = await worker.enqueue(
        {
          title: "Broken change",
          instructions: "test failure",
          requestedBy: "Robin",
        },
        { startBackground: false }
      )
      await worker.drainQueue()

      const failed = await worker.getById(job.id)
      expect(failed?.status).toBe("failed")
      expect(failed?.verificationPassed).toBe(false)
      expect(failed?.error).toContain("Verification '")
      expect(failed?.error).not.toContain("ntn_supersecret")
      expect(existsSync(join(tmp.worktreesDir, job.id))).toBe(false)

      // Simulate crash while a job was running -> recoverInterrupted marks it failed
      const job2 = await worker.enqueue(
        {
          title: "Interrupted job",
          instructions: "crash test",
          requestedBy: "Robin",
        },
        { startBackground: false }
      )
      await db.run(
        "UPDATE pr_worker_jobs SET status = 'running' WHERE id = ?",
        job2.id
      )
      expect(await worker.recoverInterrupted()).toBe(1)
      expect((await worker.getById(job2.id))?.status).toBe("failed")

      await db.close()
    } finally {
      tmp.cleanup()
    }
  })

  test("self-heals code verification failure via agent failureContext and supports retry() with human guidance", async () => {
    const tmp = await initTempGitRepo()
    let agentCalls = 0
    let sawFailureContext = false
    try {
      const db = await openBunSqliteDatabase(tmp.dbPath)
      const worker = await WorktreePrWorker.open({
        db,
        repoPath: tmp.repoDir,
        worktreesDir: tmp.worktreesDir,
        mode: "dry_run",
        maxFixAttempts: 2,
        verifyCommand: [
          "bun",
          "-e",
          "const fs = require('node:fs'); const txt = fs.readFileSync('CHECK.txt', 'utf8'); if (!txt.includes('GOOD')) { console.error('AssertionError: expected GOOD'); process.exit(1); }",
        ],
        agentRunner: async ({ worktreePath, failureContext }) => {
          agentCalls += 1
          if (!failureContext) {
            writeFileSync(join(worktreePath, "CHECK.txt"), "BROKEN\n")
            return { summary: "Initial draft of CHECK.txt" }
          }
          sawFailureContext =
            failureContext.category === "tests" &&
            failureContext.output.includes("AssertionError")
          writeFileSync(join(worktreePath, "CHECK.txt"), "GOOD\n")
          return { summary: "Fixed CHECK.txt to include GOOD" }
        },
      })

      const job = await worker.enqueue(
        {
          title: "Self-healing test",
          instructions: "Write CHECK.txt",
          requestedBy: "Robin",
        },
        { startBackground: false }
      )
      await worker.drainQueue()

      const done = await worker.getById(job.id)
      expect(done?.status).toBe("completed")
      expect(done?.verificationPassed).toBe(true)
      expect(agentCalls).toBe(2)
      expect(sawFailureContext).toBe(true)
      expect(
        done?.attempts.some(
          (a) => a.phase === "self_heal" && a.diagnosis === "tests"
        )
      ).toBe(true)

      // retry() creates a fresh job carrying human guidance
      const retried = await worker.retry(job.id, {
        requestedBy: "Robin",
        guidance: "Also add unit test coverage",
        startBackground: false,
      })
      expect(retried.id).not.toBe(job.id)
      expect(retried.instructions).toContain("Also add unit test coverage")

      await db.close()
    } finally {
      tmp.cleanup()
    }
  })

  test("runs setupCommand automatically in fresh worktree and stops after bounded maxFixAttempts", async () => {
    const tmp = await initTempGitRepo()
    let healCalls = 0
    try {
      const db = await openBunSqliteDatabase(tmp.dbPath)
      const worker = await WorktreePrWorker.open({
        db,
        repoPath: tmp.repoDir,
        worktreesDir: tmp.worktreesDir,
        mode: "dry_run",
        maxFixAttempts: 2,
        setupCommand: [
          "bun",
          "-e",
          "require('node:fs').writeFileSync('.deps_ready', 'ok')",
        ],
        verifyCommand: [
          "bun",
          "-e",
          "const fs = require('node:fs'); if (!fs.existsSync('.deps_ready')) process.exit(127); console.error('eslint error'); process.exit(1);",
        ],
        agentRunner: async ({ failureContext }) => {
          if (failureContext) healCalls += 1
          return { summary: "Attempted fix" }
        },
      })

      const job = await worker.enqueue(
        {
          title: "Bounded failure test",
          instructions: "Should stop after 2 self-heal attempts",
          requestedBy: "Robin",
        },
        { startBackground: false }
      )
      await worker.drainQueue()

      const failed = await worker.getById(job.id)
      expect(failed?.status).toBe("failed")
      expect(healCalls).toBe(2) // Hard-bounded at maxFixAttempts=2
      expect(failed?.attempts.some((a) => a.phase === "setup" && a.ok)).toBe(
        true
      )
      expect(
        failed?.attempts.filter((a) => a.phase === "self_heal").length
      ).toBe(2)
      expect(failed?.error).toContain(
        "after 2 self-heal attempt(s) [lint_or_typecheck]"
      )

      await db.close()
    } finally {
      tmp.cleanup()
    }
  })

  test("emits live onProgress updates and clones local node_modules when setupCommand fails with UnknownLockfileVersion", async () => {
    const tmp = await initTempGitRepo()
    const progressMessages: string[] = []
    try {
      // Pretend main checkout has node_modules/.sentinel installed locally
      const nmDir = join(tmp.repoDir, "node_modules")
      Bun.spawnSync(["mkdir", "-p", nmDir])
      writeFileSync(join(nmDir, ".local_deps_ok"), "yes\n")

      const db = await openBunSqliteDatabase(tmp.dbPath)
      const worker = await WorktreePrWorker.open({
        db,
        repoPath: tmp.repoDir,
        worktreesDir: tmp.worktreesDir,
        mode: "dry_run",
        setupCommand: [
          "bun",
          "-e",
          "console.error('UnknownLockfileVersion: v3'); process.exit(1);",
        ],
        verifyCommand: [
          "bun",
          "-e",
          "const fs = require('node:fs'); if (!fs.existsSync('node_modules/.local_deps_ok')) process.exit(1);",
        ],
        onProgress: async (_job, msg) => {
          progressMessages.push(msg)
        },
      })

      const job = await worker.enqueue(
        {
          title: "Local CoW deps fallback",
          instructions: "Verify lockfile fallback",
          requestedBy: "Robin",
        },
        { startBackground: false }
      )
      await worker.drainQueue()

      const done = await worker.getById(job.id)
      expect(done?.status).toBe("completed")
      expect(done?.verificationPassed).toBe(true)
      expect(progressMessages.some((m) => m.includes("workspace"))).toBe(true)
      expect(progressMessages.some((m) => m.includes("checks"))).toBe(true)

      await db.close()
    } finally {
      tmp.cleanup()
    }
  })

  test("createPiDurableCodingRunner runs native pi-durable Harness + codemode, blocks escapes & git push, and commits changes", async () => {
    const tmp = await initTempGitRepo()
    try {
      expect(getBlockedBashCommand("git push origin main")).toBeDefined()
      expect(getBlockedBashCommand("git -C . push origin main")).toBeDefined()
      expect(getBlockedBashCommand("gh pr merge 42")).toBeDefined()
      expect(getBlockedBashCommand("cat /proc/1/environ")).toBeDefined()
      expect(getBlockedBashCommand("bun run format:check")).toBeUndefined()
      expect(isPathInsideWorktree(tmp.repoDir, "README.md")).toBe(true)
      expect(isPathInsideWorktree(tmp.repoDir, "../escape.txt")).toBe(false)
      expect(isPathInsideWorktree(tmp.repoDir, "/etc/passwd")).toBe(false)

      // Symlink escape inside worktree pointing outside MUST be blocked
      const outsideTarget = join(tmp.repoDir, "..", "outside_secret.txt")
      writeFileSync(outsideTarget, "top-secret")
      symlinkSync(outsideTarget, join(tmp.repoDir, "sneaky_link.txt"))
      expect(isPathInsideWorktree(tmp.repoDir, "sneaky_link.txt")).toBe(false)

      // Subprocess env sanitizer strips secrets by default
      const prevNotion = process.env.NOTION_API_KEY
      process.env.NOTION_API_KEY = "ntn_should_never_leak"
      try {
        const sanitized = buildSanitizedSubprocessEnv({
          isolatedHome: "/tmp/iso-home",
        })
        expect(sanitized.NOTION_API_KEY).toBeUndefined()
        expect(sanitized.HOME).toBe("/tmp/iso-home")
      } finally {
        if (prevNotion === undefined) delete process.env.NOTION_API_KEY
        else process.env.NOTION_API_KEY = prevNotion
      }

      const faux = fauxProvider()
      faux.setResponses([
        fauxAssistantMessage(
          [
            fauxToolCall(
              "write",
              { path: "../escape.txt", content: "bad" },
              { id: "call_escape" }
            ),
            fauxToolCall(
              "bash",
              { command: "git push origin main" },
              { id: "call_push" }
            ),
            fauxToolCall(
              "codemode",
              {
                code: `
                  await tools.write({ path: "PI_NATIVE.txt", content: "hello from pi-durable codemode\\n" });
                  const readBack = await tools.read({ path: "PI_NATIVE.txt" });
                  return { ok: true, readBack };
                `,
              },
              { id: "call_codemode" }
            ),
          ],
          { stopReason: "toolUse" }
        ),
        fauxAssistantMessage([
          fauxText("Created PI_NATIVE.txt via native pi-durable codemode."),
        ]),
      ])
      const models = createModels()
      models.setProvider(faux.provider)
      const fauxModel = faux.getModel()

      const db = await openBunSqliteDatabase(tmp.dbPath)
      const worker = await WorktreePrWorker.open({
        db,
        repoPath: tmp.repoDir,
        worktreesDir: tmp.worktreesDir,
        mode: "dry_run",
        verifyCommand: [
          "bun",
          "-e",
          "const fs = require('node:fs'); if (!fs.readFileSync('PI_NATIVE.txt', 'utf8').includes('pi-durable codemode')) process.exit(1);",
        ],
        agentRunner: createPiDurableCodingRunner({
          models,
          provider: faux.provider.id,
          modelId: fauxModel.id,
          transcriptsDir: join(tmp.worktreesDir, ".pi-runs"),
          maxTurns: 5,
        }),
      })

      const job = await worker.enqueue(
        {
          title: "Native Pi Durable + Codemode test",
          instructions: "Create PI_NATIVE.txt",
          requestedBy: "Robin",
        },
        { startBackground: false }
      )
      await worker.drainQueue()

      const done = await worker.getById(job.id)
      expect(done?.status).toBe("completed")
      expect(done?.verificationPassed).toBe(true)
      expect(done?.diffStat).toContain("PI_NATIVE.txt")
      expect(done?.agentSummary).toContain("PI_NATIVE.txt")
      expect(existsSync(join(tmp.repoDir, "..", "escape.txt"))).toBe(false)

      await db.close()
    } finally {
      tmp.cleanup()
    }
  })
})
