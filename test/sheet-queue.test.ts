import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SheetLeadRow, SheetWriteResult } from "@/ports/sheet-sync";
import { SheetsApiError } from "@/sheets/api";
import { GoogleSheetSync } from "@/sheets/google-sheet-sync";
import { type Rpc, RpcSheetQueue, runSheetSync } from "@/sheets/sync-worker";
import { type FakeSpreadsheet, teamSheet } from "./support/fake-spreadsheet";
import { asRole, createTestDb, resetData } from "./support/test-db";

/**
 * "If a sheet write fails, queue and retry; never lose the lead."
 * The real database functions (in-memory Postgres with every migration
 * applied) driving the real sync code against an in-memory spreadsheet.
 */

let db: PGlite;
let sheet: FakeSpreadsheet;
let sync: GoogleSheetSync;
let queue: RpcSheetQueue;

/** Calls a database function the way supabase-js rpc() does. */
const rpc: Rpc = async (fn, args) => {
  const names = Object.keys(args);
  const { rows } = await db.query<Record<string, unknown>>(
    `select * from public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`,
    names.map((name) => args[name]),
  );
  const [first] = rows;
  // A scalar function comes back as one row with one column named after it.
  if (rows.length === 1 && first && Object.keys(first).join() === fn) return first[fn];
  return rows;
};

beforeAll(async () => {
  db = await createTestDb();
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await resetData(db);
  sheet = teamSheet();
  sync = new GoogleSheetSync(sheet);
  queue = new RpcSheetQueue(rpc);
});

interface LeadFields {
  phone?: string;
  isSim?: boolean;
  source?: string;
  status?: string;
  receivedAt?: string;
}

async function addLead(fields: LeadFields = {}): Promise<string> {
  const phone = fields.phone ?? "+201000001001";
  const { rows } = await db.query<{ id: string }>(
    `insert into public.leads
       (is_sim, name, phone_raw, phone_e164, source, campaign, status, received_at)
     values ($1, 'Omar Hassan', $2, $2, $3, 'New Cairo apartments', $4, $5)
     returning id`,
    [
      fields.isSim ?? true,
      phone,
      fields.source ?? "Facebook lead form",
      fields.status ?? "New",
      fields.receivedAt ?? "2026-12-19T10:00:00Z",
    ],
  );
  return rows[0].id;
}

interface QueueState {
  lead_code: string;
  dirty: boolean;
  sheet_version: number;
  sheet_synced_version: number | null;
  sheet_sync_attempts: number;
  sheet_sync_error: string | null;
  retry_in: number | null;
  human_owned: boolean;
}

async function state(id: string): Promise<QueueState> {
  const { rows } = await db.query<QueueState>(
    `select lead_code,
            sheet_dirty_at is not null as dirty,
            sheet_version::int as sheet_version,
            sheet_synced_version::int as sheet_synced_version,
            sheet_sync_attempts,
            sheet_sync_error,
            round(extract(epoch from sheet_retry_at - now()))::int as retry_in,
            human_owned_at is not null as human_owned
       from public.leads where id = $1`,
    [id],
  );
  return rows[0];
}

const makeDue = () =>
  db.exec("update public.leads set sheet_retry_at = now() - interval '1 second' where sheet_retry_at is not null");

const run = (options: { maxPasses?: number } = {}) =>
  runSheetSync({ queue, sheet: sync, holder: "worker-a", ...options });

describe("the queue", () => {
  it("holds a new lead until a pass has written it", async () => {
    const id = await addLead();
    expect(await state(id)).toMatchObject({ dirty: true, sheet_version: 1, sheet_synced_version: null });

    const summary = await run();

    expect(summary).toEqual({
      ran: true, passes: 1, written: 1, humanOwned: 0, duplicates: 0, failed: 0, error: null,
    });
    expect(sheet.rowsWithId("Leads", "SIM-00001")).toEqual([5]);
    expect(await state(id)).toMatchObject({ dirty: false, sheet_synced_version: 1, sheet_sync_error: null });
  });

  it("does nothing when nothing is queued", async () => {
    const id = await addLead();
    await run();
    const calls = sheet.calls.length;

    expect(await run()).toMatchObject({ ran: true, passes: 0, written: 0 });
    expect(sheet.calls.length).toBe(calls);
    expect((await state(id)).dirty).toBe(false);
  });

  it("queues the lead again when a value the sheet shows changes", async () => {
    const id = await addLead();
    await run();

    await db.query("update public.leads set score = 'Hot', status = 'Qualified' where id = $1", [id]);
    expect(await state(id)).toMatchObject({ dirty: true, sheet_version: 2, sheet_synced_version: 1 });

    await run();
    expect(sheet.cell("Leads", "P5")).toBe("Hot");
    expect(sheet.cell("Leads", "Q5")).toBe("Qualified");
    expect(await state(id)).toMatchObject({ dirty: false, sheet_synced_version: 2 });
  });

  it("does not queue the lead for changes the sheet does not show", async () => {
    const id = await addLead();
    await run();
    await db.query(
      `update public.leads
          set summary = 'ملخص', raw = '{"a":1}', wants_human = true, score = score
        where id = $1`,
      [id],
    );
    expect(await state(id)).toMatchObject({ dirty: false, sheet_version: 1 });
  });

  it("writes twenty new leads in one pass, in order", async () => {
    for (let i = 0; i < 20; i++) await addLead({ phone: `+20100000${String(1001 + i)}` });

    const summary = await run();

    expect(summary).toMatchObject({ passes: 1, written: 20, failed: 0 });
    expect(sheet.callsTo("batchUpdate")).toBe(1);
    expect(sheet.ids("Leads").slice(3)).toEqual(
      Array.from({ length: 20 }, (_, i) => `SIM-${String(i + 1).padStart(5, "0")}`),
    );
  });
});

describe("what the sheet row shows", () => {
  it("is the database lead, with Cairo dates and the agent's name", async () => {
    const { rows } = await db.query<{ id: string }>(
      "insert into public.agents (name) values ('Mai') returning id",
    );
    const id = await addLead({ isSim: false, receivedAt: "2026-12-19T22:30:00Z" });
    await db.query(
      `update public.leads
          set buy_or_rent = 'Buy', area = 'Sheikh Zayed', purpose = 'Invest',
              unit_type = 'Villa', size_sqm = 320, budget_egp = 21000000,
              payment_method = 'Cash', timeline = 'Within 1 month', score = 'Hot',
              status = 'Assigned', assigned_agent_id = $2,
              last_contact_at = '2026-12-20T09:15:00Z', next_action = 'First call',
              notes = 'Summary line'
        where id = $1`,
      [id, rows[0].id],
    );

    await run();

    expect(sheet.row("Leads", 5)).toEqual([
      "L-00001",
      46376, // 22:30 UTC on the 19th is already the 20th in Cairo
      "Omar Hassan",
      "01000001001",
      "Facebook lead form",
      "New Cairo apartments",
      "Buy",
      "Sheikh Zayed",
      "Invest",
      "Villa",
      320,
      21_000_000,
      "",
      "Cash",
      "Within 1 month",
      "Hot",
      "Assigned",
      "Mai",
      46376,
      "First call",
      "Summary line",
    ]);
    expect(sheet.band("Leads", 5)).toBe("20M+");
  });

  it("keeps the number as typed when it is not a valid mobile", async () => {
    await db.query(
      `insert into public.leads (is_sim, phone_raw, phone_e164, source, status)
       values (true, '0223456789', null, 'Website form', 'Lost')`,
    );
    await run();
    expect(sheet.cell("Leads", "D5")).toBe("0223456789");
  });
});

describe("when the write fails", () => {
  it("keeps the lead queued, records why, and writes it on a later run", async () => {
    const id = await addLead();
    sheet.failNext(new SheetsApiError("Google Sheets could not be reached (TypeError).", 0, true));

    const failed = await run();

    expect(failed).toMatchObject({
      ran: true, written: 0, failed: 1,
      error: "Google Sheets could not be reached (TypeError).",
    });
    expect(sheet.ids("Leads")).toHaveLength(3);
    expect(await state(id)).toMatchObject({
      dirty: true,
      sheet_sync_attempts: 1,
      sheet_sync_error: "Google Sheets could not be reached (TypeError).",
      retry_in: 5,
    });

    // Not due yet: a run in the meantime leaves it alone.
    expect(await run()).toMatchObject({ passes: 0 });

    await makeDue();
    expect(await run()).toMatchObject({ written: 1, failed: 0, error: null });
    expect(sheet.rowsWithId("Leads", "SIM-00001")).toEqual([5]);
    expect(await state(id)).toMatchObject({
      dirty: false, sheet_sync_attempts: 0, sheet_sync_error: null, retry_in: null,
    });
  });

  it("waits longer after each failure, up to an hour", async () => {
    const id = await addLead();
    const waits: (number | null)[] = [];
    for (let attempt = 0; attempt < 12; attempt++) {
      await rpc("fail_lead_sync", { p_id: id, p_error: "down" });
      waits.push((await state(id)).retry_in);
    }
    expect(waits).toEqual([5, 10, 20, 40, 80, 160, 320, 640, 1280, 2560, 3600, 3600]);
  });

  it("tries again at once when the lead itself changes", async () => {
    const id = await addLead();
    sheet.failNext(new SheetsApiError("down", 0, true));
    await run();
    expect((await state(id)).retry_in).toBe(5);

    await db.query("update public.leads set status = 'Bot chatting' where id = $1", [id]);

    expect((await state(id)).retry_in).toBeNull();
    expect(await run()).toMatchObject({ written: 1 });
    expect(sheet.cell("Leads", "Q5")).toBe("Bot chatting");
  });

  it("keeps every lead of the pass when the sheet's layout was changed", async () => {
    const a = await addLead({ phone: "+201000001001" });
    const b = await addLead({ phone: "+201000001002" });
    sheet.setCell("Leads", "H1", "Location");

    const summary = await run();

    expect(summary).toMatchObject({ written: 0, failed: 2 });
    expect(summary.error).toMatch(/Column H of the Leads tab should be headed "Area"/);
    expect([(await state(a)).dirty, (await state(b)).dirty]).toEqual([true, true]);

    sheet.setCell("Leads", "H1", "Area");
    await makeDue();
    expect(await run()).toMatchObject({ written: 2, failed: 0 });
  });

  it("keeps a lead with a value the Lists tab lacks, and writes it once the list has it", async () => {
    const good = await addLead({ phone: "+201000001001" });
    const inbound = await addLead({ phone: "+201000001002", source: "WhatsApp inbound" });

    expect(await run()).toMatchObject({ written: 1, failed: 1, error: null });
    expect((await state(good)).dirty).toBe(false);
    expect(await state(inbound)).toMatchObject({
      dirty: true,
      sheet_sync_error: 'Source "WhatsApp inbound" is not on the Lists tab',
    });

    sheet.setCell("Lists", "B5", "WhatsApp inbound");
    await makeDue();
    expect(await run()).toMatchObject({ written: 1, failed: 0 });
    expect(sheet.cell("Leads", "E6")).toBe("WhatsApp inbound");
  });

  it("retries a lead whose write landed on the wrong row after a sort", async () => {
    const id = await addLead();
    await run();
    await db.query("update public.leads set status = 'Bot chatting' where id = $1", [id]);
    sheet.onNextWrite(() => sheet.sortBy("Leads", "A", true));

    expect(await run()).toMatchObject({ written: 0, failed: 1 });
    expect(sheet.ids("Leads").sort()).toEqual(["DEMO-001", "DEMO-002", "DEMO-003", "SIM-00001"]);
    expect((await state(id)).dirty).toBe(true);

    await makeDue();
    expect(await run()).toMatchObject({ written: 1 });
    expect(sheet.lead("Leads", "SIM-00001")?.[15]).toBe("Bot chatting");
  });
});

describe("a change that arrives while the sheet is being written", () => {
  it("is not lost: the lead stays queued and the next pass writes it", async () => {
    const id = await addLead();
    let interrupted = false;
    const slowSheet = {
      async upsertLeads(rows: SheetLeadRow[]): Promise<Map<string, SheetWriteResult>> {
        const results = await sync.upsertLeads(rows);
        if (!interrupted) {
          interrupted = true; // the buyer answers while the first write is in flight
          await db.query("update public.leads set status = 'Bot chatting' where id = $1", [id]);
        }
        return results;
      },
    };

    const first = await runSheetSync({ queue, sheet: slowSheet, maxPasses: 1 });

    expect(first).toMatchObject({ passes: 1, written: 1 });
    expect(sheet.cell("Leads", "Q5")).toBe("New");
    expect(await state(id)).toMatchObject({ dirty: true, sheet_version: 2, sheet_synced_version: 1 });

    await run();
    expect(sheet.cell("Leads", "Q5")).toBe("Bot chatting");
    expect(await state(id)).toMatchObject({ dirty: false, sheet_synced_version: 2 });
  });

  it("is picked up within the same run when passes remain", async () => {
    const id = await addLead();
    let interrupted = false;
    const slowSheet = {
      async upsertLeads(rows: SheetLeadRow[]): Promise<Map<string, SheetWriteResult>> {
        const results = await sync.upsertLeads(rows);
        if (!interrupted) {
          interrupted = true;
          await db.query("update public.leads set status = 'Qualified' where id = $1", [id]);
        }
        return results;
      },
    };

    expect(await runSheetSync({ queue, sheet: slowSheet })).toMatchObject({ passes: 2, written: 2 });
    expect(sheet.cell("Leads", "Q5")).toBe("Qualified");
    expect((await state(id)).dirty).toBe(false);
  });
});

describe("a row the team has taken over", () => {
  it("is left alone, and the lead is marked as theirs", async () => {
    const id = await addLead({ status: "Assigned" });
    await run();
    sheet.setCell("Leads", "Q5", "Called");
    sheet.setCell("Leads", "U5", "Called him, viewing on Friday.");
    const theirs = sheet.row("Leads", 5);

    await db.query(
      "update public.leads set next_action = 'Call: no WhatsApp reply', score = 'Cold' where id = $1",
      [id],
    );
    const summary = await run();

    expect(summary).toMatchObject({ written: 0, humanOwned: 1, failed: 0 });
    expect(sheet.row("Leads", 5)).toEqual(theirs);
    expect(await state(id)).toMatchObject({ dirty: false, human_owned: true });
  });

  it("is not counted as a takeover when the bot itself closed the lead as Lost", async () => {
    const id = await addLead();
    await run();
    await db.query("update public.leads set score = 'Junk', status = 'Lost' where id = $1", [id]);
    await run();
    expect(sheet.cell("Leads", "Q5")).toBe("Lost");

    await db.query("update public.leads set notes = 'late note' where id = $1", [id]);
    const summary = await run();

    expect(summary).toMatchObject({ humanOwned: 1 });
    expect(sheet.cell("Leads", "U5")).toBe(""); // written once, then left alone
    expect(await state(id)).toMatchObject({ dirty: false, human_owned: false });
  });
});

describe("a phone number the sheet already has", () => {
  it("gets a note on the existing row, no new row, and leaves the queue", async () => {
    // A row from before this database existed: same number, another Lead ID.
    sheet.setRow("Leads", 5, ["SIM-00777", 46370, "Omar", "0100 000 1001", "Website form"]);
    sheet.setCell("Leads", "Q5", "Assigned");
    const id = await addLead({ phone: "+201000001001" });

    const summary = await run();

    expect(summary).toMatchObject({ written: 0, duplicates: 1, failed: 0 });
    expect(sheet.rowsWithId("Leads", "SIM-00001")).toEqual([]);
    expect(sheet.cell("Leads", "U5")).toBe(
      "Repeat inquiry 2026-12-19: Facebook lead form, New Cairo apartments (SIM-00001)",
    );
    expect(await state(id)).toMatchObject({
      dirty: false,
      sheet_sync_error: "No row: SIM-00777 in the sheet already has this phone number",
    });
  });
});

describe("one worker at a time", () => {
  it("does nothing while another worker holds the lock", async () => {
    await addLead();
    expect(await queue.acquireLock("worker-b", 120)).toBe(true);

    expect(await run()).toMatchObject({ ran: false, written: 0 });
    expect(sheet.calls).toHaveLength(0);
  });

  it("takes over a lock whose worker died", async () => {
    await addLead();
    await queue.acquireLock("worker-b", 120);
    await db.exec("update public.app_locks set expires_at = now() - interval '1 second'");

    expect(await run()).toMatchObject({ ran: true, written: 1 });
  });

  it("releases the lock when it finishes, even after a failure", async () => {
    await addLead();
    sheet.failNext(new SheetsApiError("down", 0, true));
    await run();
    expect(await queue.acquireLock("worker-b", 120)).toBe(true);
  });

  it("lets the holder extend its own lock and nobody else release it", async () => {
    expect(await queue.acquireLock("worker-a", 120)).toBe(true);
    expect(await queue.acquireLock("worker-a", 120)).toBe(true);
    await queue.releaseLock("worker-b");
    expect(await queue.acquireLock("worker-b", 120)).toBe(false);
    await queue.releaseLock("worker-a");
    expect(await queue.acquireLock("worker-b", 120)).toBe(true);
  });
});

describe("access", () => {
  it.each(["anon", "authenticated"] as const)(
    "gives the public %s role none of the queue functions",
    async (role) => {
      const id = await addLead();
      await asRole(db, role, async () => {
        const calls: [string, Record<string, unknown>][] = [
          ["list_dirty_leads", { p_limit: 10 }],
          ["acquire_sheet_lock", { p_holder: "x", p_ttl_seconds: 60 }],
          ["release_sheet_lock", { p_holder: "x" }],
          ["finish_lead_sync", { p_id: id, p_version: 1 }],
          ["fail_lead_sync", { p_id: id, p_error: "x" }],
        ];
        for (const [fn, args] of calls) {
          await expect(rpc(fn, args)).rejects.toThrow(/permission denied/);
        }
      });
    },
  );

  it("lets the server role run a whole sync", async () => {
    await addLead();
    await asRole(db, "service_role", async () => {
      expect(await run()).toMatchObject({ ran: true, written: 1 });
    });
  });
});
