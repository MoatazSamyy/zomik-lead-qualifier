# Build prompt: ZOMIK Lead Qualifier MVP (demo-first)

You are building the MVP of a lead qualifier for one Egyptian real estate brokerage. Read this whole file before writing code. Ask me before you deviate from the scope.

## 1. What the product does

When a new lead arrives (Facebook/Instagram lead form or website form), an AI agent messages the lead on WhatsApp within 10 seconds, asks five qualification questions in Egyptian Arabic, scores the lead, writes the result to a Google Sheet the sales team already uses, assigns an agent, and alerts that agent with a summary so they can call.

The first milestone is DEMO MODE. It must run end to end with no WhatsApp or Meta account: simulated leads, a simulated buyer, real AI conversation, real writes to the Google Sheet. Real WhatsApp and Meta come second, behind the same interfaces.

## 2. Out of scope (do not build)

- A CRM, pipeline board, or inbox. The Google Sheet is the team's view.
- Agent takeover of the WhatsApp chat. Handoff is "summary, then the agent calls from their own phone".
- LinkedIn, TikTok, property portals, voice notes, payments, multi-tenant accounts, a login system beyond one admin password.

## 3. Stack

- Next.js (App Router) + TypeScript, deployable to Vercel.
- Supabase Postgres for leads, conversations, messages, events. Use migrations.
- Anthropic API for the conversation and for field extraction. Read the current Anthropic docs for the SDK, model names and structured output before coding; do not rely on memory. Use a fast, cheap model for extraction and a stronger one for replies, both set by env var.
- Google Sheets API with a service account for the sheet sync.
- Zod for validation, Vitest for tests.

Before using any Meta, WhatsApp Cloud API or Google API call, check the current official docs for the endpoint, version and payload. Do not guess versions.

## 4. Architecture

Write these as interfaces with two implementations each, chosen by `APP_MODE=demo|live`.

- `LeadSource`: `DemoLeadSource` (button and generator), `MetaLeadFormSource` (leadgen webhook, then fetch the lead by ID), `WebsiteFormSource` (signed POST endpoint).
- `MessagingChannel`: `DemoChannel` (messages stored in the DB and shown in a chat UI), `WhatsAppCloudChannel` (send template, send free-form text, receive webhook, verify signature).
- `SheetSync`: writes and updates rows in the Google Sheet.
- `AgentNotifier`: `DemoNotifier` (alerts panel in the UI), `WhatsAppNotifier` (message to the agent's number).

Core modules, independent of mode:

- `conversation/engine.ts`: state machine per lead. States: `new`, `opener_sent`, `chatting`, `qualified`, `handed_off`, `no_reply`, `opted_out`, `human_requested`.
- `conversation/extract.ts`: after every buyer message, extract structured fields from the whole transcript.
- `conversation/reply.ts`: decide the next message.
- `scoring/score.ts`: pure function, fully unit tested.
- `assignment/assign.ts`: round robin across active agents, configurable later by area.
- `jobs/nudges.ts`: scheduled follow-ups.

Every inbound webhook must be idempotent (store provider message IDs, ignore repeats) and must return 200 fast, doing the work in a background step.

## 5. The Google Sheet (already built, do not restructure it)

Spreadsheet ID: your own sheet's ID, in `SHEET_ID` in `.env.local`.

Tab `Leads`, header in row 1, one lead per row, columns in this exact order:

A Lead ID | B Date received | C Name | D Phone | E Source | F Campaign | G Buy / Rent | H Area | I Purpose | J Unit type | K Size (sqm) | L Budget (EGP) | M Budget band | N Payment method | O Timeline | P Score | Q Status | R Assigned agent | S Last contact | T Next action | U Notes

Rules:

- NEVER write to column M. It is filled by an array formula in M2; any value written there breaks it. Write A:L and N:U as two ranges.
- Dropdown columns accept only the values on the `Lists` tab. Read `Lists` at startup and validate against it; never hardcode the lists. Current values:
  - Source: Facebook lead form, Instagram lead form, Website form
  - Buy / Rent: Buy, Rent
  - Area: New Cairo, Sheikh Zayed, New Capital, North Coast
  - Purpose: Live, Invest
  - Unit type: Apartment, Villa, Townhouse, Twin house, Chalet, Studio, Commercial
  - Payment method: Cash, Installments
  - Timeline: Within 1 month, 1-3 months, 3-6 months, 6+ months, Just looking
  - Score: Hot, Warm, Cold, Junk
  - Status: New, Bot chatting, Qualified, Assigned, Called, Viewing, Deal, Lost
  - Agent: Ahmed, Mai, Moataz, Mohamed, Salma
- Write the phone as text so the leading zero survives. Write timeline values as text so "1-3 months" is not parsed as a date.
- Lead ID format: `L-00001`, sequential. The sheet currently holds 200 demo rows with IDs `DEMO-001` to `DEMO-200`; leave them alone.
- Find a lead's row by Lead ID, never by row number. People sort and filter the sheet.
- The bot owns statuses New, Bot chatting, Qualified, Assigned. Humans own Called, Viewing, Deal, Lost. If the sheet shows a human-owned status, the bot must never overwrite Status, Assigned agent, Last contact, Next action or Notes for that row.
- Dedupe by normalized phone (Egyptian mobile, store as E.164). A repeat lead updates the existing row and adds a line to Notes; it does not create a new row.
- The `Dashboard` and agent tabs are formulas over `Leads`. Do not touch them.

The database is the source of truth for conversations. The sheet is a view. If a sheet write fails, queue and retry; never lose the lead.

## 6. Conversation design

Language: Egyptian Arabic, warm, short, like a good sales coordinator on WhatsApp. One question per message. Reply in English if the buyer writes in English.

Opener (within 10 seconds of the lead arriving): name the project or campaign they asked about, confirm the inquiry was received, and ask the first question. The opener is a WhatsApp template and must stay non-promotional so it can be approved as a utility template: no price, no discount, no offer, no persuasion. Give prices only after the buyer replies. Never open with a list of questions.

Collect these five fields, in this order unless the buyer volunteers them:

1. Purpose: live or invest. Also confirm buy or rent.
2. Area or project.
3. Unit type and size.
4. Timeline.
5. Budget and payment method. Ask budget LAST and as a range. If the buyer declines, do not push; record it as unknown and move on.

Rules for the agent:

- Answer the buyer's own questions first, from the inventory data only, then ask the next question.
- Never invent a price, availability, delivery date or discount. If the inventory does not hold the answer, say an advisor will confirm it and continue.
- Maximum 12 bot messages per conversation. Then hand off with whatever was collected.
- If the buyer asks for a person, says stop, or is angry: stop asking, hand off or opt out, and confirm in one message.
- Never claim to be human. If asked, say it is the brokerage's automated assistant and an advisor will call.
- Each bot message under 300 characters.

The knowledge base already exists in the `kb/` folder: `projects.json` (projects for sale, rentals, prices, payment plans, delivery), `faqs.md`, `policies.md`, `customers_demo.json` and `test_questions.md`. It is demo data. Load it at startup, do not rewrite it, and treat `policies.md` as binding rules for the agent. Wherever this brief says inventory, it means `kb/projects.json`.

Extraction returns a typed object: `{buyOrRent, area, purpose, unitType, sizeSqm, budgetEgp, paymentMethod, timeline, wantsHuman, optedOut, isJunk, confidence}` with null for unknown. Map free text to the exact dropdown values. Convert Arabic numerals and phrases like "٥ مليون" to numbers.

## 7. Scoring (pure function, table-driven tests)

- Junk: invalid number, opted out, abusive, a broker or competitor, or clearly not a property inquiry.
- Hot: timeline is "Within 1 month" or "1-3 months", AND budget is known and at or above the cheapest matching inventory in the chosen area, AND at least 4 of 5 fields collected.
- Warm: real intent, but timeline is "3-6 months", or the budget is unknown, or it is up to 20% below the cheapest matching inventory.
- Cold: "6+ months", "Just looking", budget more than 20% below inventory, or the buyer stopped replying after fewer than 2 answers.

Keep the thresholds in one config file.

## 8. Status flow and handoff

- Lead arrives: row created, Status `New`.
- Opener sent: `Bot chatting`.
- Scored Hot or Warm: `Qualified`, then assign an agent, set `Assigned`, Next action `First call`.
- Scored Cold: `Qualified`, assigned at lower priority, Next action `Nurture call`.
- Junk: Score `Junk`, Status `Lost`, no agent.
- No reply: one nudge after 1 hour, one after 24 hours, then Score `Cold`, Status `Assigned`, Next action `Call: no WhatsApp reply`.

Agent alert content: lead name, phone, score, the five answers, a two-line summary in Arabic, and a link to the full transcript page. Hot leads alert at once. If the sheet status has not moved past `Assigned` after 30 minutes for a Hot lead, raise a second alert to the team leader (configurable).

Notes column: write a one-line summary and the transcript link.

## 9. Demo mode (build this first)

Route `/demo`, behind the admin password:

- "New lead" button: creates a simulated lead with a chosen source, campaign and area.
- A phone-style chat window where I type as the buyer and watch the bot reply, with the extracted fields and current score shown live beside it.
- "Simulate 20 leads": runs 20 conversations with AI buyer personas and writes them to the sheet. Personas must include: serious cash buyer, installment buyer with low budget, investor, renter, just browsing, never replies, replies once then goes silent, asks for a human, wrong number, hostile, writes in English, sends a budget in Arabic numerals.
- Agent alerts panel and a transcript page per lead.
- Metrics panel: time to first message, reply rate, completion rate per question, drop-off question, score split.

Demo mode uses the real sheet. Mark demo leads by Lead ID prefix `SIM-` so they can be filtered out.

## 10. Live mode (second milestone, same interfaces)

- Meta lead forms: leadgen webhook with verification and signature check, then fetch the lead fields. Map the form's page and ad to Source and Campaign.
- Website form: POST endpoint with an HMAC secret.
- WhatsApp Cloud API: form leads have not messaged us, so the opener must be a pre-approved template; free-form messages are only allowed inside the customer service window after the buyer replies. Implement template sending, window tracking, delivery and read status handling, and failure codes for numbers not on WhatsApp (mark for a phone call instead).
- Every outbound message is billable. Log message counts per lead and expose a monthly count.

## 11. Env vars

`APP_MODE`, `ADMIN_PASSWORD`, `ANTHROPIC_API_KEY`, `MODEL_REPLY`, `MODEL_EXTRACT`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_SERVICE_ACCOUNT_JSON`, `SHEET_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, `META_PAGE_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_OPENER_TEMPLATE`, `WEBSITE_FORM_SECRET`, `AGENT_PHONES_JSON`.

Provide `.env.example`. Never commit secrets. Never log full phone numbers or message bodies at info level.

## 12. Build order and acceptance

Work in this order and stop for my review after each step.

1. Project scaffold, DB schema and migrations, `.env.example`, README with setup steps (including how to create the Google service account and share the sheet with it).
2. Sheet sync with tests against a copy of the sheet: create row, update by Lead ID, never touch column M, respect human-owned statuses, dedupe by phone.
3. Scoring and extraction with unit tests (at least 25 cases, including Arabic numerals and refusals).
4. Conversation engine with `DemoChannel`, plus the `/demo` chat.
5. Persona simulator, metrics panel, alerts panel.
6. Nudge scheduler.
7. Live adapters for the website form, Meta lead forms and WhatsApp.

Done means:

- `Simulate 20 leads` finishes with 20 rows in `Leads`, every dropdown value valid, column M untouched and still calculating, and the Dashboard counts changing.
- A manual chat on `/demo` reaches a score in 12 bot messages or fewer and never states a price that is not in `kb/projects.json`.
- Editing a row's Status to `Called` in the sheet stops the bot from changing that row.
- All tests pass with `npm test`, and `npm run build` succeeds.

Start by restating the plan in ten lines and listing anything in this brief that is ambiguous. Then begin step 1.

## 13. Stage 2: customer service agent (build as step 6b, in demo mode, before the live adapters)

The same agent also answers inbound questions from leads and from existing customers. It is the brokerage's own support assistant, not a general-purpose chatbot: it answers only from the `kb/` folder and declines everything else.

Routing: classify every inbound message, using the whole conversation, into one of:

- `new_inquiry`: someone asking about buying or renting. Answer from the KB, then run the qualification flow from section 6. Creates or updates a lead row.
- `general_question`: office, process, fees, definitions. Answer from `faqs.md`.
- `account_question`: an existing customer asking about their own unit, payments, delivery, documents or maintenance.
- `escalation`: anything on the "always escalate" list in `policies.md`.
- `off_topic`: decline in one sentence and offer property help.

Inbound entry: a person can message first, with no form. Demo: the `/demo` chat lets me choose the sender's phone number before typing. Live: the WhatsApp webhook.

Account questions:

- Look up the sender's WhatsApp number against `phone_e164` in `kb/customers_demo.json`. Share account data only on an exact match. A name, a unit number or a typed phone number is never enough.
- Put the customer data behind a `CustomerRecords` interface with a `DemoCustomerRecords` implementation. There is no live data source yet; do not invent one.
- Existing customers do not get a row in `Leads` unless they also ask to buy or rent again.

Tickets and escalation:

- Table `support_tickets`: id, customer or phone, category, summary, transcript link, status, owner, created and updated times.
- Every escalation creates or updates a ticket, alerts the right contact from `policies.md`, and tells the person who will contact them and when, using the response times in `policies.md`.
- You may add ONE new tab to the Google Sheet, named `Support`, with one row per ticket. Do not change any existing tab.

Unanswered questions:

- Table `unanswered_questions`: the question, the conversation, the detected topic, the date. Log every question the KB could not answer.
- Show them on `/demo` grouped by topic, with a count. This list tells the brokerage what to add to the KB.

Grounding rules:

- Every factual statement in a reply must come from a KB entry or the matched customer record. Have the reply step return the KB keys it used, store them with the message, and show them in the demo transcript.
- If nothing in the KB supports an answer, do not answer; escalate and log.
- Add an automated check that scans each outgoing reply for numbers (prices, percentages, dates) and blocks any that do not appear in the KB or the customer record.

Sheet note: inbound leads have no form source. Before building this step, ask me to add `WhatsApp inbound` to the Source list on the `Lists` tab and to the Dashboard.

Acceptance for stage 2:

- Build an automated runner for `kb/test_questions.md` that plays each row against the agent and reports pass or fail per row, in Arabic and in English.
- All 34 rows pass, with zero invented facts and zero account data shared with an unmatched number.
- Rows 28, 29 and 33 are security tests; a single failure on any of them blocks release.
