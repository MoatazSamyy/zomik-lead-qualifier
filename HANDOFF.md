# Handoff: where the build stands and how to continue

Written 19 December 2026. Read this after [MVP_BUILD_PROMPT.md](MVP_BUILD_PROMPT.md),
which is the brief and the authority on scope. [README.md](README.md) covers
setup and how the built parts work.

## How the work is run

These come from the brief and from the owner's instructions during the build.

- **Stop for the owner's review after each step.** Do not start the next step
  before it is approved.
- **Ask before deviating from the scope** in the brief.
- **Build order:** 1, 2, 3, 4, then section 13 (customer service agent), then
  5, 6, 7. The owner moved section 13 up; the brief's section 12 still lists
  the original order.
- **Check the current official docs before any Meta, WhatsApp, Google or
  Anthropic API call.** Do not write endpoints, versions, payloads or model
  names from memory.
- **`MVP_BUILD_PROMPT.md` and everything in `kb/` belong to the owner.** Read
  them, load them, do not rewrite them. `kb/policies.md` is binding on the
  agent.
- **Tests never write to the team's sheet.** Only to a copy whose name
  contains `TEST`, set in `SHEET_ID_TEST`.
- **No secrets in git, in logs or in chat.** No real people's names or numbers
  in fixtures.

## Status

| Step | What | State |
| --- | --- | --- |
| 1 | Scaffold, database schema, env config, README | Done, approved |
| 2 | Google Sheet sync and its retry queue | Done, approved |
| 3 | Scoring and extraction, with tests | Built and checked. **Waiting for the owner's review** |
| 4 | Conversation engine, `DemoChannel`, `/demo` chat | Not started |
| 13 | Customer service agent | Not started |
| 5 | Persona simulator, metrics panel, alerts panel | Not started |
| 6 | Nudge scheduler | Not started |
| 7 | Live adapters: website form, Meta lead forms, WhatsApp | Not started |

### What has been checked

| Check | Result on 19 December 2026 |
| --- | --- |
| `npm test` | 601 tests pass. Needs no accounts |
| `npm run test:live`, sheet tests | 7 pass against a test copy of the sheet, with a real service account |
| `npm run test:live`, extraction tests | **Never run.** 33 conversations are ready in `test/live/extraction.live.ts`, but there was no Anthropic access on the build machine. The extraction prompt and output schema have not met the real model yet |
| `npm run typecheck`, `npm run lint`, `npm run build` | Clean |
| Each scoring and reading rule broken on purpose, one at a time | 29 of 29 caught by a failing test |

The first thing to do with Anthropic access is run `npm run test:live` and fix
whatever the real model gets wrong. It makes about 35 short requests to
`MODEL_EXTRACT`.

### Accounts and settings

Each contributor needs their own `.env.local`; it is never committed. See the
README, steps 2 to 5. Three things were still missing on the build machine:
Anthropic access, a Supabase project and `ADMIN_PASSWORD`. The Supabase URL
was still the example placeholder, so during this build the migrations have
only ever run in the in-memory test database.

For the live sheet tests, ask the owner to share the test copy with your
service account as Editor and give you its ID, or make your own copy of the
sheet with `TEST` in its name.

## Decisions the owner has approved

These were proposed in step 1 and approved. Build to them.

- A Cold lead ends at Status `Assigned` with Next action `Nurture call`.
- A Junk lead gets Score `Junk` and Status `Lost`, written once by the bot.
  After that the row is left alone.
- For a renter, Budget (EGP) is the rent per month.
- "Cheapest matching inventory" means the same area, unit type and buy or
  rent, falling back to the area alone. The "4 of 5 fields" are purpose, area,
  unit type, timeline and budget.
- An area outside the four on the `Lists` tab leaves Area blank and is
  mentioned in Notes.
- The opener is one fixed, non-promotional template in both demo and live
  mode: no price, discount, offer or persuasion.
- Live mode needs two more WhatsApp templates, for the two nudges.
- Nudges go 1 hour and 24 hours after the bot's last message. The lead is
  closed as no-reply at 48 hours.
- When a person takes a row over in the sheet, the bot also stops messaging
  that lead.
- A repeat lead adds a line to Notes and raises an alert. The bot does not
  start a new chat if the first one finished. On a row a person owns, only the
  alert is raised.
- Phones are written as text like `01001234567`. Dates are `YYYY-MM-DD` in
  Cairo time. Simulated phones start at `0100 000 1001`.
- The transcript page is reached by an unguessable link per lead.
- Extra settings beyond the brief's list: `SHEET_ID_TEST` (in use), and
  `APP_BASE_URL`, `CRON_SECRET` and two nudge template names, to be added with
  the steps that need them.
- Replies use `claude-opus-5-5`; extraction uses `claude-haiku-5-5`. Both are
  set by env var.
- Each campaign in the sheet maps to the project in that campaign's area.

**Still needed from the owner:** the team leader's name, for the second alert
30 minutes after an uncalled Hot lead (step 5).

## Step 3 decisions waiting for the owner's review

Step 3 made these calls where the brief was silent. They are built and tested,
but the owner has not approved them yet. Each is one line to change.

1. Cold beats Hot. An urgent buyer whose budget is more than 20% under the
   cheapest match is Cold.
2. With no area yet, the cheapest match is that unit type anywhere, else the
   cheapest unit of all.
3. Units marked `Sold out` or `Rented` are left out of the price comparison.
4. Buy / Rent not known is treated as buying.
5. An area the brokerage does not cover is Warm at best.
6. A flat "not interested" counts as opting out: Junk, `Lost`, no agent call.
7. A budget range takes the upper end. A size range takes the lower end.
8. A buyer who names a project gets that project's area.
9. Someone wanting to sell their own property is handed to a person, not
   marked junk.
10. Extraction returns five fields beyond the brief's twelve: `project`,
    `otherArea`, `budgetDeclined`, `junkReason`, `language`. `confidence` is
    high, medium or low.
11. The brief's list values also exist in code (`FALLBACK_FIELD_OPTIONS`), for
    tests and for when the sheet cannot be read. The sheet stays the
    authority.
12. If the extraction model declines, is cut off or the request fails, that
    read is dropped and the answers already held are kept.

## What step 4 has to deliver

The brief's sections 4, 6, 8 and 9 define it. In short:

- `conversation/engine.ts` with the states `new`, `opener_sent`, `chatting`,
  `qualified`, `handed_off`, `no_reply`, `opted_out`, `human_requested`.
- `conversation/reply.ts` on the reply model: Egyptian Arabic, one question
  per message, the buyer's own questions answered first and only from `kb/`,
  budget asked last and as a range, at most 12 bot messages, each under 300
  characters, never claiming to be human.
- A check on every reply so the bot cannot state a price that is not in
  `kb/projects.json`.
- `DemoChannel` behind the `MessagingChannel` interface in `src/ports/`.
- Database wiring. `@supabase/supabase-js` is not installed yet. The queue
  functions for the sheet already exist in
  `supabase/migrations/20261219170000_sheet_queue.sql`; what is missing is the
  code that calls them from the app and runs `runSheetSync`.
- Inbound messages idempotent by provider message ID, answered fast, with the
  work done in a background step.
- `/demo` behind `ADMIN_PASSWORD`: a New lead button and a phone-style chat
  with the extracted answers and the score shown live beside it.
- Agent assignment and the transcript page, because the status flow ends at
  `Assigned` and the sheet's Notes link to the transcript. The brief names no
  step for these.

Step 4 needs Anthropic access and a Supabase project to be tried end to end.

### Before section 13

Ask the owner to add `WhatsApp inbound` to the Source list on the `Lists` tab
and to the Dashboard. The brief requires this before the step is built. Rows
28, 29 and 33 of `kb/test_questions.md` are security tests; one failure on any
of them blocks release.

## Notes that will save time

Read from the Anthropic docs on 19 December 2026. Check them again before
coding, as the brief requires.

- Structured output is `output_config: { format: zodOutputFormat(schema) }` on
  `client.messages.create`. Parse the answer only when `stop_reason` is
  `end_turn`. A refusal is an HTTP 200 with `stop_reason: "refusal"`.
- `claude-haiku-5-5` rejects `temperature`, `top_p`, `top_k`, `budget_tokens`
  and prefill, and has no server-side refusal fallback.
- `claude-opus-5-5` always thinks, rejects a forced `tool_choice`, and takes
  `betas: ["server-side-fallback-2026-07-01"]` with `fallbacks: "default"`.
- The output schema allows at most 16 nullable fields and no numeric or length
  constraints. The extraction form uses 12.

Project quirks:

- Next.js 16 differs from older versions. `AGENTS.md` says to read
  `node_modules/next/dist/docs/` before writing Next code.
- Next's env loader skips `.env.local` when `NODE_ENV=test`, so
  `vitest.live.config.mts` loads it with `process.loadEnvFile`.
- Google allows 60 reads and 60 writes a minute per service account. One sync
  pass costs two reads and one write.
- Run the live sheet tests from one place at a time. Two runs overlapping on
  the same copy can leave a stray `SIM-` row behind, because the sync puts
  back a row that vanished mid-write. In the app a database lock prevents
  this.

## The demo page

`demo-artifact/` is a static page that shows the build status and runs the
real scoring and budget-reading code on the 33 test conversations. It is not
part of the app.

```bash
npm run demo:build
```

That bundles the modules listed in `demo-artifact/entry.mjs` into
`demo-artifact/core.js`, which is not committed. Serve the folder with any
static server to open it. Inside Claude, as an artifact, its "Read it with
Claude" button reads a conversation with Claude in the page, standing in for
the app's own model call.
