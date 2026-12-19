-- Sheet sync queue
--
-- "If a sheet write fails, queue and retry; never lose the lead."
--
-- The leads table already records whether a lead's sheet row is behind
-- (sheet_dirty_at). This migration makes that automatic and safe to retry:
--   - a trigger marks a lead dirty whenever a value the sheet shows changes;
--   - a version number stops a finished write from clearing a change that
--     arrived while the write was in flight;
--   - failures back off, from five seconds up to an hour;
--   - a lock lets one worker write to the sheet at a time.

alter table public.leads
  add column sheet_version bigint not null default 1,   -- +1 on every sheet-visible change
  add column sheet_synced_version bigint,               -- the version the sheet shows
  add column sheet_retry_at timestamptz;                -- after a failure: not before this

-- Marks the lead dirty when a column the sheet shows has changed. Bookkeeping
-- updates (sheet_*, human_owned_at, updated_at) do not count, or finishing a
-- sync would queue the lead again for ever.
create function public.mark_lead_sheet_dirty() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.sheet_version := 1;
    new.sheet_dirty_at := coalesce(new.sheet_dirty_at, now());
    return new;
  end if;

  if (new.lead_code, new.name, new.phone_raw, new.phone_e164, new.source,
      new.campaign, new.received_at, new.buy_or_rent, new.area, new.purpose,
      new.unit_type, new.size_sqm, new.budget_egp, new.payment_method,
      new.timeline, new.score, new.status, new.assigned_agent_id,
      new.last_contact_at, new.next_action, new.notes)
     is distinct from
     (old.lead_code, old.name, old.phone_raw, old.phone_e164, old.source,
      old.campaign, old.received_at, old.buy_or_rent, old.area, old.purpose,
      old.unit_type, old.size_sqm, old.budget_egp, old.payment_method,
      old.timeline, old.score, old.status, old.assigned_agent_id,
      old.last_contact_at, old.next_action, old.notes)
  then
    new.sheet_version := old.sheet_version + 1;
    new.sheet_dirty_at := now();
    new.sheet_retry_at := null;   -- a fresh change is worth a prompt try
  end if;
  return new;
end
$$;

create trigger leads_mark_sheet_dirty
  before insert or update on public.leads
  for each row execute function public.mark_lead_sheet_dirty();

create index leads_sheet_retry_idx on public.leads (sheet_retry_at)
  where sheet_dirty_at is not null;

-- ------------------------------------------------------------------ locks

create table public.app_locks (
  name text primary key,
  holder text not null,
  expires_at timestamptz not null
);

-- True when the caller now holds the sheet lock. A lock is taken when free or
-- expired, and extended when the caller already holds it. The expiry frees a
-- lock whose worker died.
create function public.acquire_sheet_lock(
  p_holder text,
  p_ttl_seconds integer default 120
)
returns boolean
language sql
set search_path = ''
as $$
  with claimed as (
    insert into public.app_locks as l (name, holder, expires_at)
    values ('sheet_sync', p_holder, now() + make_interval(secs => p_ttl_seconds))
    on conflict (name) do update
      set holder = excluded.holder,
          expires_at = excluded.expires_at
      where l.expires_at < now() or l.holder = excluded.holder
    returning 1
  )
  select exists (select 1 from claimed);
$$;

create function public.release_sheet_lock(p_holder text)
returns void
language sql
set search_path = ''
as $$
  delete from public.app_locks
   where name = 'sheet_sync' and holder = p_holder;
$$;

-- ------------------------------------------------------------------ queue

-- Leads whose sheet row is behind and that are due for a try, oldest first,
-- with everything a sheet row needs.
create function public.list_dirty_leads(p_limit integer default 100)
returns table (
  id uuid,
  sheet_version bigint,
  lead_code text,
  received_at timestamptz,
  name text,
  phone_raw text,
  phone_e164 text,
  source text,
  campaign text,
  buy_or_rent text,
  area text,
  purpose text,
  unit_type text,
  size_sqm integer,
  budget_egp bigint,
  payment_method text,
  timeline text,
  score text,
  status text,
  assigned_agent text,
  last_contact_at timestamptz,
  next_action text,
  notes text
)
language sql
stable
set search_path = ''
as $$
  select l.id, l.sheet_version, l.lead_code, l.received_at, l.name,
         l.phone_raw, l.phone_e164, l.source, l.campaign, l.buy_or_rent,
         l.area, l.purpose, l.unit_type, l.size_sqm, l.budget_egp,
         l.payment_method, l.timeline, l.score, l.status, a.name,
         l.last_contact_at, l.next_action, l.notes
    from public.leads l
    left join public.agents a on a.id = l.assigned_agent_id
   where l.sheet_dirty_at is not null
     and (l.sheet_retry_at is null or l.sheet_retry_at <= now())
   order by l.sheet_dirty_at, l.lead_code
   limit p_limit;
$$;

-- The sheet now shows version p_version of the lead. The lead leaves the
-- queue only if it has not changed since that version was read.
create function public.finish_lead_sync(
  p_id uuid,
  p_version bigint,
  p_human_owned boolean default false,
  p_note text default null
)
returns void
language sql
set search_path = ''
as $$
  update public.leads l
     set sheet_synced_at = now(),
         sheet_synced_version = p_version,
         sheet_sync_attempts = 0,
         sheet_sync_error = left(p_note, 500),
         sheet_retry_at = null,
         human_owned_at = case
           when p_human_owned then coalesce(l.human_owned_at, now())
           else l.human_owned_at
         end,
         sheet_dirty_at = case
           when l.sheet_version = p_version then null
           else l.sheet_dirty_at
         end
   where l.id = p_id;
$$;

-- The write failed. The lead stays queued and is tried again after 5, 10, 20
-- ... seconds, at most an hour apart.
create function public.fail_lead_sync(p_id uuid, p_error text)
returns void
language sql
set search_path = ''
as $$
  update public.leads l
     set sheet_sync_attempts = l.sheet_sync_attempts + 1,
         sheet_sync_error = left(p_error, 500),
         sheet_retry_at = now() + make_interval(
           secs => least(3600, 5 * power(2, least(l.sheet_sync_attempts, 20)))
         )
   where l.id = p_id;
$$;

-- ----------------------------------------------------------------- access

alter table public.app_locks enable row level security;
revoke all on table public.app_locks from anon, authenticated;
grant all on table public.app_locks to service_role;

revoke execute on function
  public.mark_lead_sheet_dirty(),
  public.acquire_sheet_lock(text, integer),
  public.release_sheet_lock(text),
  public.list_dirty_leads(integer),
  public.finish_lead_sync(uuid, bigint, boolean, text),
  public.fail_lead_sync(uuid, text)
  from public, anon, authenticated;

grant execute on function
  public.mark_lead_sheet_dirty(),
  public.acquire_sheet_lock(text, integer),
  public.release_sheet_lock(text),
  public.list_dirty_leads(integer),
  public.finish_lead_sync(uuid, bigint, boolean, text),
  public.fail_lead_sync(uuid, text)
  to service_role;
