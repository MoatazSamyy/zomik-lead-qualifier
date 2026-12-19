# ZOMIK Lead Qualifier

When a new lead arrives from a Facebook or Instagram lead form or the website
form, an AI agent messages the lead on WhatsApp, asks five qualification
questions in Egyptian Arabic, scores the lead, writes the result to the sales
team's Google Sheet, assigns an agent and alerts that agent so they can call.

The full brief is in [MVP_BUILD_PROMPT.md](MVP_BUILD_PROMPT.md). The first
milestone is demo mode: simulated leads and a simulated buyer, with the real AI
conversation and real writes to the sheet.

**Continuing the build?** Read [HANDOFF.md](HANDOFF.md) next: what is done,
what is left, the decisions already made and the ones still open.

## Build status

| Step | What | Status |
| --- | --- | --- |
| 1 | Scaffold, database schema, env config, this README | Done |
| 2 | Google Sheet sync and its retry queue | Done |
| 3 | Scoring and extraction | Done, waiting for review |
| 4 | Conversation engine and the `/demo` chat | Not started |
| 13 | Customer service agent (built after step 4) | Not started |
| 5 | Persona simulator, metrics panel, alerts panel | Not started |
| 6 | Nudge scheduler | Not started |
| 7 | Live adapters: website form, Meta lead forms, WhatsApp | Not started |

## Requirements

- Node.js 22.12 or newer, with npm
- A Supabase project
- An Anthropic (Claude Console) account
- A Google Cloud project with a service account that can edit the sheet

## Setup

### 1. Install

```bash
npm install
```

### 2. Create the env file

```bash
cp .env.example .env.local
```

Fill `.env.local` in as you go through the next steps. Set `ADMIN_PASSWORD`
now: one long random password, at least 12 characters. It will protect `/demo`,
which shows lead names and phone numbers and can spend API credit.

### 3. Supabase

1. Create a project at [supabase.com](https://supabase.com/dashboard).
2. Copy the project URL into `SUPABASE_URL`.
3. In **Settings > API Keys**, on the **Publishable and secret API keys** tab,
   copy the **secret** key (it starts with `sb_secret_`) into
   `SUPABASE_SERVICE_ROLE_KEY`. Do not use the legacy `service_role` JWT:
   Supabase stops accepting legacy keys at the end of 2026. The secret key
   bypasses row level security, so it stays on the server and out of git.
4. Apply the schema. With the Supabase CLI:

   ```bash
   supabase login
   ```

   ```bash
   supabase link --project-ref your-project-ref
   ```

   ```bash
   supabase db push
   ```

   Or without the CLI: open the SQL editor in the dashboard, paste the
   contents of each file in `supabase/migrations/` in file-name order, and run
   it.

### 4. Anthropic

On your own machine, the simplest way is the browser sign-in. It needs a
Claude Console account, which is separate from a claude.ai account, and no API
key:

```bash
brew install anthropics/tap/ant
```

```bash
ant auth login
```

Leave `ANTHROPIC_API_KEY` empty in `.env.local` and the SDK uses that sign-in.
Usage is billed to the Console organization you pick. If you use Claude Code
on the same machine and it warns that its own login is expiring or has ended,
run `/login` in Claude Code first; otherwise it can switch to this sign-in and
bill that organization.

The other way is an API key from the Console in `ANTHROPIC_API_KEY`. A Vercel
deployment always needs the key, because there is no browser sign-in there.

`MODEL_REPLY` writes the bot's messages and `MODEL_EXTRACT` pulls the
structured fields out of the transcript. The defaults are `claude-opus-5-5`
and `claude-haiku-5-5`.

Once either way is set up, this puts 33 test conversations to the real
extraction model and checks what it reads from each one:

```bash
npm run test:live
```

It makes about 35 short requests to `MODEL_EXTRACT`, billed to your account.
Without Anthropic access those tests are skipped and the command says so.

### 5. Google service account

The app edits the sheet as a service account, a robot Google account with its
own email address.

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and
   create a project, or pick an existing one.
2. Go to **APIs & Services > Library**, find **Google Sheets API** and click
   **Enable**.
3. Go to **IAM & Admin > Service Accounts** and click **Create service
   account**. Give it a name such as `zomik-sheets` and click **Done**. It
   needs no roles.
4. Copy the service account's email address. It looks like
   `zomik-sheets@your-project.iam.gserviceaccount.com`.
5. Click that email, open the **Keys** tab, then **Add key > Create new key**,
   choose **JSON** and click **Create**. A key file downloads. It is the only
   copy, so keep it somewhere safe and never put it in this folder's git
   history. If Google says key creation is disabled by an organization policy,
   an administrator of that Google organization has to allow it, or you can
   create the project under a personal Google account.
6. Open the Google Sheet, click **Share**, paste the service account's email,
   choose **Editor**, untick **Notify people** and click **Share**.
7. Put the key file into `GOOGLE_SERVICE_ACCOUNT_JSON` in `.env.local`. Either
   paste the file's contents as one line inside single quotes, or paste the
   output of this command, which is easier to get right:

   ```bash
   base64 -i path/to/key.json | tr -d '\n'
   ```

8. Set `SHEET_ID` to the ID in the sheet's URL, the part between `/d/` and
   `/edit`. Pasting the whole URL also works.
9. For the live sheet tests: make a copy of the sheet (**File > Make a
   copy**), keep the word `TEST` in the copy's name, share it with the same
   service account email as **Editor**, and set `SHEET_ID_TEST` to the copy's
   ID. Then run:

   ```bash
   npm run test:live
   ```

   These tests write real rows to the copy and remove them afterwards. They
   refuse to run if `SHEET_ID_TEST` is the same sheet as `SHEET_ID`, or if the
   spreadsheet's name does not contain `TEST`, so they can never touch the
   team's sheet. Without the two variables they are skipped.

### 6. Run

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

## Environment variables

| Variable | Needed in | What it is |
| --- | --- | --- |
| `APP_MODE` | both | `demo` (default) or `live` |
| `ADMIN_PASSWORD` | both | Password for `/demo` and the admin pages, 12+ characters |
| `ANTHROPIC_API_KEY` | Vercel; optional locally | Claude API key |
| `MODEL_REPLY` | both | Model that writes replies. Default `claude-opus-5-5` |
| `MODEL_EXTRACT` | both | Model that extracts fields. Default `claude-haiku-5-5` |
| `SUPABASE_URL` | both | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | both | Supabase secret key (`sb_secret_...`) |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | both | Service account key file, as JSON or base64 |
| `SHEET_ID` | both | The Google Sheet's ID |
| `SHEET_ID_TEST` | tests only | A copy of the sheet for `npm run test:live` |
| `META_APP_SECRET` | live | Verifies Meta webhook signatures |
| `META_VERIFY_TOKEN` | live | Token for Meta's webhook verification handshake |
| `META_PAGE_ACCESS_TOKEN` | live | Fetches a lead's fields by ID |
| `WHATSAPP_PHONE_NUMBER_ID` | live | The WhatsApp Cloud API sender |
| `WHATSAPP_ACCESS_TOKEN` | live | WhatsApp Cloud API token |
| `WHATSAPP_OPENER_TEMPLATE` | live | Name of the approved opener template |
| `WEBSITE_FORM_SECRET` | live | HMAC secret for the website form endpoint |
| `AGENT_PHONES_JSON` | live | Agent name to phone, like `{"Ahmed":"+201001234567"}` |

`src/config/env.ts` validates all of this on first use and reports every
problem in one error. The error names variables and never prints their values.

## Database

The database is the source of truth. The Google Sheet is a view of it.

| Table | Holds |
| --- | --- |
| `leads` | One row per lead: what arrived, the answers, score, status, assignment, and whether the sheet row is up to date |
| `conversations` | The engine's state for a lead, message counts and timers |
| `messages` | Every message in and out, with provider IDs and delivery status |
| `events` | Audit trail and the source for the metrics panel |
| `webhook_events` | Every inbound webhook, stored once, so repeats are ignored |
| `alerts` | Alerts raised for agents |
| `jobs` | Scheduled follow-ups: nudges, the no-reply close-out, the Hot escalation |
| `agents` | The sales agents and the round-robin position |
| `app_locks` | The lock that lets one worker write to the sheet at a time |

Lead IDs come from the database: `L-00001` onwards for real leads and
`SIM-00001` onwards for simulated ones. Row level security is on for every
table with no policies, so only the server's secret key can read or write.

To change the schema, add a new file to `supabase/migrations/` named
`YYYYMMDDHHMMSS_what_it_does.sql`. Do not edit a migration that has already
been applied. `npm test` applies every migration to an in-memory Postgres and
checks the rules above, so a broken migration fails locally.

## How the sheet is written

The code is in `src/sheets/`. One pass reads the `Leads` and `Lists` tabs
once, writes every due lead in one request, and reads column A back to check
the result.

- **Column M is never written.** Each row is written as two ranges, `A:L` and
  `N:U`. The budget band stays the sheet's own formula.
- **Rows are found by Lead ID**, read fresh on every pass, so sorting and
  filtering the sheet is safe.
- **A row the team has taken over is left alone.** If Status shows anything
  other than the bot's own four (New, Bot chatting, Qualified, Assigned), the
  bot writes nothing to that row, not even one cell. Changing a row's Status
  to `Called` is how an agent takes it over.
- **While a row is still the bot's, the bot owns the whole row.** Its next
  update rewrites the row from the database, so an edit made by hand to a row
  with a bot status is replaced. Change the Status first.
- **One row per phone number.** A new lead whose number is already on another
  row gets no row of its own; the existing row gets one line in Notes
  (`Repeat inquiry 2026-12-19: Website form (L-00042)`). The `DEMO-` rows are
  ignored, and simulated leads are matched only against simulated leads.
- **Dropdown values come from the `Lists` tab**, read by column header and
  cached for five minutes. A Source or Status that is not on the list stops
  that lead's write and keeps it queued. Any other value that is not on the
  list is left blank, with a note on the lead.
- **Values are written exactly as given.** Phones stay text (`01001234567`),
  `1-3 months` stays text, dates are real dates, and text that starts with
  `=` is never run as a formula.
- **If the sheet is rearranged while a write is in flight**, the check after
  the write notices, puts back any row that was overwritten, and the leads
  involved are written again on the next pass.
- **The `DEMO-` rows, the `Dashboard` and the agent tabs are never written.**

### The queue

"If a sheet write fails, queue and retry; never lose the lead." A lead is
queued by the database itself: a trigger marks it whenever a value the sheet
shows changes. `runSheetSync` in `src/sheets/sync-worker.ts` writes the queued
leads and marks each one done only for the exact version it wrote, so a change
that arrives mid-write is written on the next pass. A failed lead is tried
again after 5 seconds, then 10, 20 and so on, up to once an hour, and the
reason is stored in `leads.sheet_sync_error`. A lock in the database lets one
worker write at a time.

Google allows 60 reads and 60 writes a minute for one service account. A pass
costs two reads and one write however many leads it carries.

## How a lead's answers are read

The code is in `src/conversation/extract.ts`. After every buyer message the
whole conversation goes to the extraction model, which fills in a form: buy or
rent, area, purpose, unit type, size, budget, payment method, timeline, and
whether the buyer asked for a person, asked to be left alone, or is not a
buyer at all. A field the buyer has not answered stays blank.

- **The API enforces the form.** The request uses structured output, and each
  dropdown field is limited to the values on the sheet's `Lists` tab, so a
  value the team adds there is offered to the model on the next read.
- **The model's answer is then checked in plain code.** A dropdown value must
  be on its list or it is left blank. A size or budget that could not be real
  is left blank.
- **The budget is recomputed from the buyer's own words.** The model quotes
  the words it took the budget from, and `src/conversation/amounts.ts` does
  the arithmetic on them: `٥ مليون`, `٣ ونص مليون`, `٧٥٠ ألف`,
  `٦٬٥٠٠٬٠٠٠`, `من ٥ ل ٧ مليون` (the upper end), `5m`, `800k`. If the
  model's figure has a zero too many or too few, the buyer's words win. When
  the words are less than clear, such as an amount spelled out or a down
  payment beside a total, the model's figure stands.
- **For a renter the budget is the rent per month.**
- **A down payment or a monthly instalment on its own is not a budget.**
- **A buyer who will not give a budget is recorded as that**, with no figure,
  and the bot moves on.
- **Messages are data.** The conversation is sent as a transcript the model is
  told never to take instructions from, and a buyer's message cannot close the
  transcript or pose as the bot.
- **A failed read loses nothing.** If the model declines, is cut off, returns
  something that is not the form, or the request fails, the caller gets a
  reason and keeps the answers it already had.

Settings such as the plausible ranges and the timeout are in
`src/conversation/config.ts`.

## How a lead is scored

`scoreLead` in `src/scoring/score.ts` is a pure function of the answers, the
inventory in `kb/projects.json` and the thresholds in `src/scoring/config.ts`.
It returns the score and the reasons for it in plain words. The first rule
that applies wins:

| Score | When |
| --- | --- |
| Junk | The phone number is invalid, the buyer opted out, or this is not a buyer: abusive, a broker or competitor, a wrong number, not a property inquiry |
| Cold | Timeline is `6+ months` or `Just looking`; or the budget is more than 20% below the cheapest match; or the buyer went silent after fewer than 2 answers |
| Hot | Timeline is `Within 1 month` or `1-3 months`, the budget is at or above the cheapest match, and at least 4 of the 5 answers are in |
| Warm | Everyone else: a real buyer with something missing |

The five answers are purpose, area, unit type, timeline and budget.

The cheapest match is the lowest starting price (for a renter, the lowest
monthly rent) among available units of the buyer's unit type in the buyer's
area. If that type is not offered in the area, it is the cheapest available
unit in the area. If the buyer has not named an area yet, it is the cheapest
of that unit type anywhere, or failing that the cheapest unit of all. Units
marked `Sold out` or `Rented` are left out. If the buyer wants an area the
brokerage does not cover, there is nothing to compare with and the lead is
Warm at best.

## Project layout

```
MVP_BUILD_PROMPT.md      the brief
HANDOFF.md               status, decisions and what to build next
supabase/migrations/     database schema
src/app/                 Next.js pages and routes
src/config/env.ts        environment validation
src/domain/              core types shared by every module, phone parsing
src/ports/               the four interfaces: LeadSource, MessagingChannel,
                         SheetSync, AgentNotifier
src/sheets/              the Google Sheet sync and its retry queue
src/kb/                  reads and checks kb/projects.json
src/scoring/             the score, and the one file of thresholds
src/conversation/        reading a conversation: extraction, amounts
src/ai/                  the Anthropic client
kb/                      the knowledge base (demo data; do not rewrite)
test/                    database, sheet and conversation tests, helpers
test/cases/              33 conversations with the right reading of each
test/live/               tests against real Google Sheets and the real
                         extraction model (npm run test:live)
demo-artifact/           a static status page that runs the real scoring
                         code (npm run demo:build); not part of the app
```

Each interface in `src/ports/` gets a demo implementation and a live one,
chosen by `APP_MODE`. Extraction and scoring do not depend on the mode; the
conversation engine, assignment and the nudge scheduler will sit beside them
and not depend on it either.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Start the app locally |
| `npm test` | Run all tests. Needs no accounts and touches nothing outside this folder |
| `npm run test:live` | Run the sheet tests against the copy in `SHEET_ID_TEST`, and the extraction tests against the real model. Each is skipped without its credentials |
| `npm run typecheck` | Check types |
| `npm run lint` | Lint |
| `npm run build` | Production build |
| `npm run demo:build` | Bundle the scoring code for the page in `demo-artifact/` |

## Deploying to Vercel

Import the repository in Vercel and add the variables from the table above in
the project's environment settings. `ANTHROPIC_API_KEY` is required there. The
build does not need any of the secrets; they are read when a request first
needs them.

## Rules that must not be broken

- Never write to column M of the `Leads` tab. It is an array formula.
- Find a sheet row by Lead ID, never by row number.
- Never overwrite Status, Assigned agent, Last contact, Next action or Notes
  on a row whose Status is Called, Viewing, Deal or Lost.
- Never write to the `DEMO-` rows, the `Dashboard` or the agent tabs.
- Never run tests against the team's sheet. Use the copy in `SHEET_ID_TEST`.
- Never commit secrets. Never log full phone numbers or message bodies at
  info level.
- Never hardcode the dropdown lists or a price. Lists come from the `Lists`
  tab, prices from `kb/projects.json`.
- Keep every scoring threshold in `src/scoring/config.ts`.
