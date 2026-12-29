# Courage

The WhatsApp bot for One Less Lonely Winter. It helps organizers with events, feature requests and sign-ups.

**Status:** in testing. It uses a sandbox copy of the sign-ups database and one test group. It isn't deployed from this repository yet.

## Where things live

| Path                       | What it does                                                                  |
| -------------------------- | ----------------------------------------------------------------------------- |
| `apps/courage`             | Starts the bot, checks its settings, serves webhooks on localhost             |
| `apps/courage/skills`      | Short guides the bot reads before answering                                   |
| `packages/courage`         | Less Lonely features: events, sign-ups, vibe checks, feature board, reminders |
| `packages/agent-core`      | Engine: permissions, memory, approvals, polls, schedules, SQLite storage      |
| `packages/agent-whatsapp`  | WhatsApp connection through WAHA, with sending limits                         |
| `packages/agent-pr-worker` | Builds feature requests in a separate Git worktree; dry run by default        |

The `agent-*` packages must not import Less Lonely code.

## Sign-ups

People can sign up through the Tally form or by chatting with Courage. Both save a Pending entry in Notion for the organizers to check.

- The chat (`packages/courage/src/intake.ts`) asks the form's questions in a fixed order and saves nothing until the person says yes to a summary.
- AI only helps with loosely worded choices and side questions. It is never sent the email or phone answers.
- Cards never show contact details. They link to the Notion entry.
- New entries are refused if the settings point at the live sign-ups database.
- Turn the chat on with `intake` in `config.json`. Private chats are off, because the bot still needs its own number.

### Checking sign-ups

With `signUpQueueEnabled` (`packages/courage/src/sign-up-queue.ts`):

- **Courage looks into each new sign-up**: whether the link opens, whether the gathering is already on the calendar, repeat sign-ups, and anything odd in the description. A person always decides.
- **Each one gets a two-line message.** Reply "more" to open the full card with a poll. A ⏳ shows that someone has it open, and comes off if they hand it back ("let someone else decide") or after 2 hours without a decision.
- **Once someone decides**, in the poll or in Notion, that message gets a ✅ or ❌. Asking about the same sign-up again says who decided and when.
- **"Courage, next"** goes through everyone waiting, oldest first. **"Courage, sign-ups"** shows the count.
- **The weekday morning brief** says how many are waiting, and when someone has waited 5 days or more. It needs `feedsEnabled`.

People who were already waiting when it is switched on don't get a message; they show up in the count and in "Courage, next".

Without it, each sign-up posts its full card and poll.

For the form, point a Tally webhook at `/webhooks/tally` and set `TALLY_WEBHOOK_SECRET`. Only expose that one path to the internet.

## Run it

```bash
cp apps/courage/config.example.json apps/courage/config.json
cp apps/courage/.env.example apps/courage/.env.local
cd apps/courage
docker compose -f docker-compose.waha.yml --env-file .env.local up -d
bun run start
```

`bun run waha:groups` lists group IDs for `config.json`. The health check is `GET /health`.

Never commit `config.json`, `.env.local`, databases or WhatsApp sessions: they hold phone numbers, group IDs and keys. Use made-up numbers (`555-01xx`) in tests.

## Check it

```bash
bun run courage:typecheck
bun run courage:test
```
