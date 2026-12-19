import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { LEAD_STATES } from "@/domain/lead";
import { asRole, createTestDb, resetData, TABLES } from "./support/test-db";

let db: PGlite;

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await resetData(db);
});

interface LeadRow {
  id: string;
  lead_code: string;
}

async function insertLead(
  fields: { phone?: string | null; isSim?: boolean; leadCode?: string } = {},
): Promise<LeadRow> {
  const phone = fields.phone === undefined ? "+201001234567" : fields.phone;
  const { rows } = await db.query<LeadRow>(
    `insert into public.leads (lead_code, is_sim, phone_raw, phone_e164, source, status)
     values ($1, $2, $3, $4, 'Website form', 'New')
     returning id, lead_code`,
    [fields.leadCode ?? null, fields.isSim ?? false, phone ?? "not a number", phone],
  );
  return rows[0];
}

async function insertConversation(leadId: string, state = "new"): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.conversations (lead_id, channel, state)
     values ($1, 'demo', $2) returning id`,
    [leadId, state],
  );
  return rows[0].id;
}

async function insertAgents(...names: string[]): Promise<void> {
  for (const name of names) {
    await db.query("insert into public.agents (name) values ($1)", [name]);
  }
}

async function claimAgent(area: string | null = null): Promise<string | null> {
  const { rows } = await db.query<{ name: string }>(
    "select name from public.claim_next_agent($1)",
    [area],
  );
  return rows[0]?.name ?? null;
}

describe("migrations", () => {
  it("create every table with row level security on", async () => {
    const { rows } = await db.query<{ relname: string; relrowsecurity: boolean }>(
      `select c.relname, c.relrowsecurity
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
        order by c.relname`,
    );
    expect(rows.map((r) => r.relname)).toEqual([...TABLES].sort());
    expect(rows.every((r) => r.relrowsecurity)).toBe(true);
  });
});

describe("lead IDs", () => {
  it("number live leads L-00001, L-00002 in order", async () => {
    const first = await insertLead({ phone: "+201001234567" });
    const second = await insertLead({ phone: "+201001234568" });
    expect([first.lead_code, second.lead_code]).toEqual(["L-00001", "L-00002"]);
  });

  it("number simulated leads on their own SIM- counter", async () => {
    await insertLead({ phone: "+201001234567" });
    const sim = await insertLead({ phone: "+201001234567", isSim: true });
    const live = await insertLead({ phone: "+201001234568" });
    expect(sim.lead_code).toBe("SIM-00001");
    expect(live.lead_code).toBe("L-00002");
  });

  it("keep growing past five digits instead of truncating", async () => {
    await db.exec("select setval('public.lead_code_live_seq', 99999)");
    const lead = await insertLead();
    expect(lead.lead_code).toBe("L-100000");
  });

  it("reject a code whose prefix disagrees with the simulated flag", async () => {
    await expect(insertLead({ leadCode: "L-00009", isSim: true })).rejects.toThrow(
      /leads_code_matches_kind/,
    );
    await expect(insertLead({ leadCode: "DEMO-001" })).rejects.toThrow(
      /leads_code_matches_kind/,
    );
  });
});

describe("dedupe by phone", () => {
  it("rejects a second live lead with the same normalised phone", async () => {
    await insertLead({ phone: "+201001234567" });
    await expect(insertLead({ phone: "+201001234567" })).rejects.toThrow(
      /leads_phone_unique/,
    );
  });

  it("lets a simulated lead reuse a live lead's phone", async () => {
    await insertLead({ phone: "+201001234567" });
    const sim = await insertLead({ phone: "+201001234567", isSim: true });
    expect(sim.lead_code).toBe("SIM-00001");
  });

  it("never collides on leads without a valid phone", async () => {
    await insertLead({ phone: null });
    const second = await insertLead({ phone: null });
    expect(second.lead_code).toBe("L-00002");
  });
});

describe("conversations", () => {
  it("allow exactly the states the engine defines", async () => {
    const { rows } = await db.query<{ def: string }>(
      `select pg_get_constraintdef(oid) as def
         from pg_constraint
        where conrelid = 'public.conversations'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) like '%state%'`,
    );
    expect(rows).toHaveLength(1);
    const inDatabase = [...rows[0].def.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(inDatabase.sort()).toEqual([...LEAD_STATES].sort());
  });

  it("reject an unknown state", async () => {
    const lead = await insertLead();
    await expect(insertConversation(lead.id, "paused")).rejects.toThrow(/check constraint/);
  });

  it("allow one open conversation per lead, and another once it is closed", async () => {
    const lead = await insertLead();
    const first = await insertConversation(lead.id);
    await expect(insertConversation(lead.id)).rejects.toThrow(
      /conversations_one_open_per_lead/,
    );
    await db.query("update public.conversations set closed_at = now() where id = $1", [first]);
    await expect(insertConversation(lead.id)).resolves.toBeTruthy();
  });

  it("stamp updated_at on every change", async () => {
    const lead = await insertLead();
    const id = await insertConversation(lead.id);
    await db.query(
      "update public.conversations set updated_at = now() - interval '1 day' where id = $1",
      [id],
    );
    const { rows } = await db.query<{ fresh: boolean }>(
      `update public.conversations set state = 'chatting' where id = $1
       returning updated_at > now() - interval '1 minute' as fresh`,
      [id],
    );
    expect(rows[0].fresh).toBe(true);
  });
});

describe("idempotency", () => {
  it("stores a provider message ID once and ignores the repeat", async () => {
    const lead = await insertLead();
    const conversation = await insertConversation(lead.id);
    const insert = () =>
      db.query(
        `insert into public.messages
           (conversation_id, lead_id, direction, channel, body, provider_message_id, status)
         values ($1, $2, 'in', 'whatsapp', 'hello', 'wamid.ABC', 'received')
         on conflict (channel, provider_message_id) do nothing
         returning id`,
        [conversation, lead.id],
      );
    expect((await insert()).rows).toHaveLength(1);
    expect((await insert()).rows).toHaveLength(0);
  });

  it("lets demo messages without a provider ID through every time", async () => {
    const lead = await insertLead();
    const conversation = await insertConversation(lead.id);
    for (const body of ["one", "two"]) {
      await db.query(
        `insert into public.messages (conversation_id, lead_id, direction, channel, body, status)
         values ($1, $2, 'in', 'demo', $3, 'received')`,
        [conversation, lead.id, body],
      );
    }
    const { rows } = await db.query<{ body: string }>(
      "select body from public.messages where conversation_id = $1 order by seq",
      [conversation],
    );
    expect(rows.map((r) => r.body)).toEqual(["one", "two"]);
  });

  it("stores a webhook event once and ignores the repeat", async () => {
    const insert = () =>
      db.query(
        `insert into public.webhook_events (provider, provider_event_id, payload)
         values ('meta_leadgen', 'leadgen-123', '{}')
         on conflict (provider, provider_event_id) do nothing
         returning id`,
      );
    expect((await insert()).rows).toHaveLength(1);
    expect((await insert()).rows).toHaveLength(0);
  });

  it("alerts once per lead and kind, except for repeat leads", async () => {
    const lead = await insertLead();
    const alert = (kind: string) =>
      db.query(
        `insert into public.alerts (lead_id, kind, channel, body)
         values ($1, $2, 'demo', 'alert text')`,
        [lead.id, kind],
      );
    await alert("new_lead");
    await expect(alert("new_lead")).rejects.toThrow(/alerts_once_per_lead/);
    await alert("repeat_lead");
    await expect(alert("repeat_lead")).resolves.toBeTruthy();
  });
});

describe("claim_next_agent", () => {
  it("goes round the active agents in turn", async () => {
    await insertAgents("Salma", "Ahmed", "Mai");
    const order = [];
    for (let i = 0; i < 7; i++) order.push(await claimAgent());
    expect(order).toEqual(["Ahmed", "Mai", "Salma", "Ahmed", "Mai", "Salma", "Ahmed"]);
  });

  it("skips inactive agents", async () => {
    await insertAgents("Ahmed", "Mai", "Salma");
    await db.exec("update public.agents set active = false where name = 'Mai'");
    const order = [];
    for (let i = 0; i < 4; i++) order.push(await claimAgent());
    expect(order).toEqual(["Ahmed", "Salma", "Ahmed", "Salma"]);
  });

  it("returns nobody when no agent is active", async () => {
    await insertAgents("Ahmed");
    await db.exec("update public.agents set active = false");
    expect(await claimAgent()).toBeNull();
  });

  it("keeps an area for the agents who cover it, plus those with no area set", async () => {
    await insertAgents("Ahmed", "Mai", "Salma");
    await db.exec(`
      update public.agents set areas = '{North Coast}' where name = 'Ahmed';
      update public.agents set areas = '{New Cairo}' where name = 'Mai';
    `);
    const order = [];
    for (let i = 0; i < 4; i++) order.push(await claimAgent("North Coast"));
    expect(order).toEqual(["Ahmed", "Salma", "Ahmed", "Salma"]);
  });
});

describe("claim_due_jobs", () => {
  async function insertJob(leadId: string, kind: string, runAt: string): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.jobs (lead_id, kind, run_at)
       values ($1, $2, now() + $3::interval) returning id`,
      [leadId, kind, runAt],
    );
    return rows[0].id;
  }

  async function claim(): Promise<string[]> {
    const { rows } = await db.query<{ id: string }>(
      "select id from public.claim_due_jobs()",
    );
    return rows.map((r) => r.id);
  }

  it("hands out a due job once and leaves future jobs alone", async () => {
    const lead = await insertLead();
    const due = await insertJob(lead.id, "nudge", "-1 minute");
    await insertJob(lead.id, "no_reply_close", "1 day");
    expect(await claim()).toEqual([due]);
    expect(await claim()).toEqual([]);
    const { rows } = await db.query<{ status: string; attempts: number }>(
      "select status, attempts from public.jobs where id = $1",
      [due],
    );
    expect(rows[0]).toEqual({ status: "running", attempts: 1 });
  });

  it("hands a job out again when its worker's lock has expired", async () => {
    const lead = await insertLead();
    const job = await insertJob(lead.id, "hot_escalation", "-1 minute");
    await claim();
    await db.query(
      "update public.jobs set locked_until = now() - interval '1 second' where id = $1",
      [job],
    );
    expect(await claim()).toEqual([job]);
  });

  it("allows one active job per lead and kind, and a new one after it finishes", async () => {
    const lead = await insertLead();
    const first = await insertJob(lead.id, "nudge", "1 hour");
    await expect(insertJob(lead.id, "nudge", "2 hours")).rejects.toThrow(
      /jobs_one_active_per_lead_kind/,
    );
    await db.query("update public.jobs set status = 'cancelled' where id = $1", [first]);
    await expect(insertJob(lead.id, "nudge", "2 hours")).resolves.toBeTruthy();
  });
});

describe("access", () => {
  it("lets the server role create leads and call the functions", async () => {
    await insertAgents("Ahmed");
    await asRole(db, "service_role", async () => {
      const lead = await insertLead();
      expect(lead.lead_code).toBe("L-00001");
      await db.query("update public.leads set score = 'Hot' where id = $1", [lead.id]);
      expect(await claimAgent()).toBe("Ahmed");
      await expect(db.query("select * from public.claim_due_jobs()")).resolves.toBeTruthy();
    });
  });

  it.each(["anon", "authenticated"] as const)(
    "gives the public %s role nothing",
    async (role) => {
      await insertLead();
      await asRole(db, role, async () => {
        for (const table of TABLES) {
          await expect(db.query(`select * from public.${table}`)).rejects.toThrow(
            /permission denied/,
          );
        }
        await expect(insertLead({ phone: "+201001234569" })).rejects.toThrow(
          /permission denied/,
        );
        await expect(db.query("select * from public.claim_next_agent()")).rejects.toThrow(
          /permission denied/,
        );
        await expect(db.query("select * from public.claim_due_jobs()")).rejects.toThrow(
          /permission denied/,
        );
      });
    },
  );
});
