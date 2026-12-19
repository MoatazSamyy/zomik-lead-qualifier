-- ZOMIK Lead Qualifier: initial schema
--
-- The database is the source of truth for leads and conversations. The Google
-- Sheet is a view of it. All access is server-side with the Supabase secret
-- key, which runs as service_role. Row level security is on with no policies,
-- and the API roles anon and authenticated lose every grant on these objects.
--
-- Columns that mirror sheet dropdowns (source, area, unit_type, timeline,
-- score, status and so on) hold the exact sheet values. They have no CHECK
-- constraints on purpose: the allowed values live in the sheet's Lists tab and
-- the app validates against that tab, so the lists are never hardcoded here.

-- ---------------------------------------------------------------- helpers

create function public.set_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

-- ----------------------------------------------------------------- agents

-- A counter, not a timestamp, orders the round robin: two assignments in the
-- same clock tick would otherwise tie and send both leads to one agent.
create sequence public.agent_assignment_seq;

create table public.agents (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,            -- equals a value in Lists!Agent
  phone_e164 text,                      -- from AGENT_PHONES_JSON, live mode only
  active boolean not null default true,
  is_team_leader boolean not null default false,
  areas text[],                         -- null = any area; area routing comes later
  assignment_turn bigint,               -- round-robin cursor, from agent_assignment_seq
  last_assigned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger agents_set_updated_at
  before update on public.agents
  for each row execute function public.set_updated_at();

-- Picks the active agent whose last turn was longest ago and moves the cursor,
-- in one statement so two leads arriving together get two different agents.
create function public.claim_next_agent(p_area text default null)
returns setof public.agents
language sql
set search_path = ''
as $$
  update public.agents a
     set assignment_turn = nextval('public.agent_assignment_seq'),
         last_assigned_at = now()
   where a.id = (
     select c.id
       from public.agents c
      where c.active
        and (p_area is null or c.areas is null or p_area = any (c.areas))
      order by c.assignment_turn nulls first, c.name
      limit 1
      for update skip locked
   )
  returning a.*;
$$;

-- ------------------------------------------------------------------ leads

create sequence public.lead_code_live_seq;
create sequence public.lead_code_sim_seq;

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  lead_code text not null unique,       -- L-00001 or SIM-00001, set by trigger
  is_sim boolean not null default false,

  -- as received
  name text,
  phone_raw text not null,
  phone_e164 text,                      -- null when not a valid Egyptian mobile
  source text not null,
  campaign text,
  area_hint text,                       -- area the form or campaign implies
  external_id text,                     -- the provider's own ID for this lead
  raw jsonb,                            -- original payload, for audit
  received_at timestamptz not null default now(),
  repeat_count integer not null default 0 check (repeat_count >= 0),
  last_repeat_at timestamptz,

  -- qualification answers
  buy_or_rent text,
  area text,
  project text,                         -- free text; the sheet has no column for it
  purpose text,
  unit_type text,
  size_sqm integer check (size_sqm > 0),
  budget_egp bigint check (budget_egp > 0),
  budget_declined boolean not null default false,
  payment_method text,
  timeline text,
  wants_human boolean not null default false,
  opted_out boolean not null default false,
  is_junk boolean not null default false,
  junk_reason text,
  extraction jsonb,                     -- last full extraction, with confidence
  language text check (language in ('ar', 'en')),

  -- outcome
  score text,
  status text not null,                 -- the Status the bot wants in the sheet
  assigned_agent_id uuid references public.agents (id),
  assigned_at timestamptz,
  last_contact_at timestamptz,
  next_action text,
  summary text,                         -- two-line Arabic summary for the agent
  notes text,                           -- what the bot writes to the Notes column
  transcript_token text not null unique
    default replace(gen_random_uuid()::text, '-', ''),

  -- sheet projection
  sheet_dirty_at timestamptz default now(),  -- non-null = sheet row is behind
  sheet_synced_at timestamptz,
  sheet_sync_attempts integer not null default 0,
  sheet_sync_error text,
  human_owned_at timestamptz,           -- when the sheet first showed a human-owned status

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- Dedupe by normalised phone. Simulated leads dedupe among themselves.
  -- Rows without a valid number (phone_e164 null) never collide.
  constraint leads_phone_unique unique (is_sim, phone_e164),
  constraint leads_code_matches_kind check (
    (is_sim and lead_code ~ '^SIM-[0-9]{5,}$')
    or (not is_sim and lead_code ~ '^L-[0-9]{5,}$')
  )
);

create function public.set_lead_code() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  n bigint;
begin
  if new.lead_code is null then
    if new.is_sim then
      n := nextval('public.lead_code_sim_seq');
      new.lead_code := 'SIM-' || lpad(n::text, greatest(5, length(n::text)), '0');
    else
      n := nextval('public.lead_code_live_seq');
      new.lead_code := 'L-' || lpad(n::text, greatest(5, length(n::text)), '0');
    end if;
  end if;
  return new;
end
$$;

create trigger leads_set_code
  before insert on public.leads
  for each row execute function public.set_lead_code();

create trigger leads_set_updated_at
  before update on public.leads
  for each row execute function public.set_updated_at();

create index leads_received_idx on public.leads (received_at desc);
create index leads_assigned_agent_idx on public.leads (assigned_agent_id);
create index leads_sheet_dirty_idx on public.leads (sheet_dirty_at)
  where sheet_dirty_at is not null;

-- ---------------------------------------------------------- conversations

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads (id) on delete cascade,
  channel text not null check (channel in ('demo', 'whatsapp')),
  state text not null default 'new' check (state in (
    'new', 'opener_sent', 'chatting', 'qualified', 'handed_off',
    'no_reply', 'opted_out', 'human_requested'
  )),
  persona text,                         -- simulator persona, demo only
  bot_message_count integer not null default 0 check (bot_message_count >= 0),
  nudge_count integer not null default 0 check (nudge_count >= 0),
  current_field text,                   -- the question the bot is waiting on
  opener_sent_at timestamptz,
  first_reply_at timestamptz,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  window_expires_at timestamptz,        -- WhatsApp customer service window
  closed_at timestamptz,
  close_reason text,
  locked_until timestamptz,             -- one worker at a time per conversation
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

create unique index conversations_one_open_per_lead
  on public.conversations (lead_id) where closed_at is null;
create index conversations_lead_idx on public.conversations (lead_id);

-- --------------------------------------------------------------- messages

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,   -- stable order in a conversation
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  lead_id uuid not null references public.leads (id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  channel text not null check (channel in ('demo', 'whatsapp')),
  kind text not null default 'text' check (kind in ('text', 'template')),
  purpose text check (purpose in ('opener', 'reply', 'nudge', 'closing')),
  asked_field text,                     -- which question this bot message asked
  body text not null,
  template_name text,
  provider_message_id text,             -- repeats of the same ID are ignored
  status text not null check (status in (
    'received', 'queued', 'sent', 'delivered', 'read', 'failed'
  )),
  status_at timestamptz not null default now(),
  error_code text,
  billable boolean not null default false,
  created_at timestamptz not null default now(),
  constraint messages_provider_id_unique unique (channel, provider_message_id)
);

create index messages_conversation_seq_idx on public.messages (conversation_id, seq);
create index messages_lead_idx on public.messages (lead_id);
create index messages_billable_idx on public.messages (created_at) where billable;

-- ----------------------------------------------------------------- events

-- Audit trail and the source for the metrics panel. Never put message bodies
-- or full phone numbers in data; those live in messages and leads.
create table public.events (
  id bigint generated always as identity primary key,
  lead_id uuid references public.leads (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete cascade,
  type text not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index events_lead_idx on public.events (lead_id, id);
create index events_conversation_idx on public.events (conversation_id);
create index events_type_idx on public.events (type, created_at);

-- --------------------------------------------------------- webhook_events

-- Every inbound webhook lands here first. The unique key makes repeats a
-- no-op, and the stored payload lets the route answer 200 before the work.
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('meta_leadgen', 'whatsapp', 'website_form')),
  provider_event_id text not null,
  payload jsonb not null,
  status text not null default 'received' check (status in (
    'received', 'processing', 'processed', 'failed'
  )),
  attempts integer not null default 0,
  error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  constraint webhook_events_provider_id_unique unique (provider, provider_event_id)
);

create index webhook_events_unprocessed_idx on public.webhook_events (received_at)
  where status in ('received', 'failed');

-- ----------------------------------------------------------------- alerts

create table public.alerts (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads (id) on delete cascade,
  agent_id uuid references public.agents (id),   -- null = the whole team
  kind text not null check (kind in (
    'new_lead', 'hot_not_called', 'human_requested', 'repeat_lead', 'no_whatsapp'
  )),
  urgent boolean not null default false,
  channel text not null check (channel in ('demo', 'whatsapp')),
  body text not null,                            -- the alert as sent
  payload jsonb not null default '{}'::jsonb,    -- score, answers, transcript link
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts integer not null default 0,
  error text,
  provider_message_id text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

-- A retry must not alert twice. Only a repeat lead may alert more than once.
create unique index alerts_once_per_lead on public.alerts (lead_id, kind)
  where kind <> 'repeat_lead';
create index alerts_lead_idx on public.alerts (lead_id);
create index alerts_agent_idx on public.alerts (agent_id);
create index alerts_recent_idx on public.alerts (created_at desc);

-- ------------------------------------------------------------------- jobs

-- Scheduled follow-ups: nudges, the no-reply close-out, the Hot escalation.
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('nudge', 'no_reply_close', 'hot_escalation')),
  lead_id uuid not null references public.leads (id) on delete cascade,
  conversation_id uuid references public.conversations (id) on delete cascade,
  run_at timestamptz not null,
  status text not null default 'pending' check (status in (
    'pending', 'running', 'done', 'cancelled', 'failed'
  )),
  attempts integer not null default 0,
  locked_until timestamptz,
  payload jsonb not null default '{}'::jsonb,
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger jobs_set_updated_at
  before update on public.jobs
  for each row execute function public.set_updated_at();

create unique index jobs_one_active_per_lead_kind on public.jobs (lead_id, kind)
  where status in ('pending', 'running');
create index jobs_due_idx on public.jobs (run_at) where status = 'pending';
create index jobs_lead_idx on public.jobs (lead_id);
create index jobs_conversation_idx on public.jobs (conversation_id);

-- Hands due jobs to one worker. Also picks up a job whose worker died, once
-- its lock has expired.
create function public.claim_due_jobs(
  p_limit integer default 20,
  p_lock_seconds integer default 120
)
returns setof public.jobs
language sql
set search_path = ''
as $$
  update public.jobs j
     set status = 'running',
         attempts = j.attempts + 1,
         locked_until = now() + make_interval(secs => p_lock_seconds)
   where j.id in (
     select c.id
       from public.jobs c
      where (c.status = 'pending' and c.run_at <= now())
         or (c.status = 'running' and c.locked_until < now())
      order by c.run_at
      limit p_limit
      for update skip locked
   )
  returning j.*;
$$;

-- ----------------------------------------------------------------- access

alter table public.agents enable row level security;
alter table public.leads enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.events enable row level security;
alter table public.webhook_events enable row level security;
alter table public.alerts enable row level security;
alter table public.jobs enable row level security;

revoke all on table
  public.agents, public.leads, public.conversations, public.messages,
  public.events, public.webhook_events, public.alerts, public.jobs
  from anon, authenticated;

grant all on table
  public.agents, public.leads, public.conversations, public.messages,
  public.events, public.webhook_events, public.alerts, public.jobs
  to service_role;

revoke all on sequence
  public.lead_code_live_seq, public.lead_code_sim_seq, public.agent_assignment_seq
  from anon, authenticated;
grant usage, select on sequence
  public.lead_code_live_seq, public.lead_code_sim_seq, public.agent_assignment_seq
  to service_role;

revoke execute on function
  public.set_updated_at(), public.set_lead_code(),
  public.claim_next_agent(text), public.claim_due_jobs(integer, integer)
  from public, anon, authenticated;

grant execute on function
  public.set_updated_at(), public.set_lead_code(),
  public.claim_next_agent(text), public.claim_due_jobs(integer, integer)
  to service_role;
