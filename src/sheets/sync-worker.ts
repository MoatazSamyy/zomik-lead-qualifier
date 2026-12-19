import { randomUUID } from "node:crypto";
import { z } from "zod";
import { parseEgyptianMobile } from "@/domain/phone";
import type { SheetLeadRow, SheetSync, SheetWriteResult } from "@/ports/sheet-sync";
import { cairoDate } from "./dates";

/**
 * Moves leads from the database to the sheet, and keeps them queued until
 * the sheet has them.
 *
 * The database is the source of truth; the sheet is a view. A lead is
 * "dirty" from the moment a value the sheet shows changes until a pass has
 * written that exact version. If Google is down the lead simply stays dirty
 * and is tried again later, so no lead is ever lost to a failed write.
 */

export interface QueuedLead {
  id: string;
  /** The lead's version when it was read. Marking it synced names this version. */
  version: number;
  row: SheetLeadRow;
}

export interface SheetQueue {
  /** True when this worker now holds the lock, or already held it. */
  acquireLock(holder: string, ttlSeconds: number): Promise<boolean>;
  releaseLock(holder: string): Promise<void>;
  /** Leads whose sheet row is behind and that are due for a try, oldest first. */
  listDirty(limit: number): Promise<QueuedLead[]>;
  markSynced(
    lead: QueuedLead,
    outcome: { humanOwned: boolean; note: string | null },
  ): Promise<void>;
  markFailed(lead: QueuedLead, error: string): Promise<void>;
}

/**
 * Calls a database function by name. Returns what supabase-js `rpc` returns
 * in `data`: rows for a table function, the bare value for a scalar one.
 */
export type Rpc = (fn: string, args: Record<string, unknown>) => Promise<unknown>;

const nullableNumber = z.union([z.null(), z.coerce.number()]);
const nullableDate = z.union([z.null(), z.coerce.date()]);
const nullableText = z.string().nullable();

const dirtyLeadSchema = z.object({
  id: z.string(),
  sheet_version: z.coerce.number(),
  lead_code: z.string(),
  received_at: z.coerce.date(),
  name: nullableText,
  phone_raw: z.string(),
  phone_e164: nullableText,
  source: z.string(),
  campaign: nullableText,
  buy_or_rent: nullableText,
  area: nullableText,
  purpose: nullableText,
  unit_type: nullableText,
  size_sqm: nullableNumber,
  budget_egp: nullableNumber,
  payment_method: nullableText,
  timeline: nullableText,
  score: nullableText,
  status: z.string(),
  assigned_agent: nullableText,
  last_contact_at: nullableDate,
  next_action: nullableText,
  notes: nullableText,
});

type DirtyLead = z.infer<typeof dirtyLeadSchema>;

/** A database lead as the sheet shows it. Dates are Cairo calendar dates. */
export function toSheetRow(lead: DirtyLead): SheetLeadRow {
  return {
    leadId: lead.lead_code,
    dateReceived: cairoDate(lead.received_at),
    name: lead.name,
    phone:
      parseEgyptianMobile(lead.phone_e164 ?? lead.phone_raw)?.national ??
      lead.phone_raw,
    source: lead.source,
    campaign: lead.campaign,
    buyOrRent: lead.buy_or_rent,
    area: lead.area,
    purpose: lead.purpose,
    unitType: lead.unit_type,
    sizeSqm: lead.size_sqm,
    budgetEgp: lead.budget_egp,
    paymentMethod: lead.payment_method,
    timeline: lead.timeline,
    score: lead.score,
    status: lead.status,
    assignedAgent: lead.assigned_agent,
    lastContact: lead.last_contact_at ? cairoDate(lead.last_contact_at) : null,
    nextAction: lead.next_action,
    notes: lead.notes,
  };
}

/** The queue as the database functions in supabase/migrations define it. */
export class RpcSheetQueue implements SheetQueue {
  constructor(private readonly rpc: Rpc) {}

  async acquireLock(holder: string, ttlSeconds: number): Promise<boolean> {
    const held = await this.rpc("acquire_sheet_lock", {
      p_holder: holder,
      p_ttl_seconds: ttlSeconds,
    });
    return held === true;
  }

  async releaseLock(holder: string): Promise<void> {
    await this.rpc("release_sheet_lock", { p_holder: holder });
  }

  async listDirty(limit: number): Promise<QueuedLead[]> {
    const rows = await this.rpc("list_dirty_leads", { p_limit: limit });
    return z
      .array(dirtyLeadSchema)
      .parse(rows ?? [])
      .map((lead) => ({
        id: lead.id,
        version: lead.sheet_version,
        row: toSheetRow(lead),
      }));
  }

  async markSynced(
    lead: QueuedLead,
    outcome: { humanOwned: boolean; note: string | null },
  ): Promise<void> {
    await this.rpc("finish_lead_sync", {
      p_id: lead.id,
      p_version: lead.version,
      p_human_owned: outcome.humanOwned,
      p_note: outcome.note,
    });
  }

  async markFailed(lead: QueuedLead, error: string): Promise<void> {
    await this.rpc("fail_lead_sync", { p_id: lead.id, p_error: error });
  }
}

export interface SheetSyncSummary {
  /** False when another worker held the lock and this run did nothing. */
  ran: boolean;
  passes: number;
  /** Rows created or brought up to date. */
  written: number;
  /** Leads left alone because the team owns the row. */
  humanOwned: number;
  /** Leads without a row because another row already has their phone. */
  duplicates: number;
  /** Leads still queued after this run, with the reason stored on the lead. */
  failed: number;
  /** Set when a whole pass failed: Google unreachable, or the sheet's layout changed. */
  error: string | null;
}

export interface SheetSyncRun {
  queue: SheetQueue;
  sheet: Pick<SheetSync, "upsertLeads">;
  /** Names this worker in the lock. Random by default. */
  holder?: string;
  /** Leads per pass. One pass is one read and one write of the sheet. Default 100. */
  batchSize?: number;
  /** Stops a run that keeps finding work. Default 5. */
  maxPasses?: number;
  /** The lock frees itself after this long if the worker dies. Default 120. */
  lockSeconds?: number;
}

const fold = (text: string) => text.trim().toLowerCase();

const message = (error: unknown) =>
  error instanceof Error ? error.message : "Unknown error";

/**
 * Writes every due lead to the sheet. Safe to call from anywhere, any number
 * of times: one caller at a time does the work and the rest return at once.
 */
export async function runSheetSync(run: SheetSyncRun): Promise<SheetSyncSummary> {
  const { queue, sheet } = run;
  const holder = run.holder ?? randomUUID();
  const lockSeconds = run.lockSeconds ?? 120;
  const summary: SheetSyncSummary = {
    ran: false,
    passes: 0,
    written: 0,
    humanOwned: 0,
    duplicates: 0,
    failed: 0,
    error: null,
  };

  if (!(await queue.acquireLock(holder, lockSeconds))) return summary;
  summary.ran = true;
  try {
    for (let pass = 0; pass < (run.maxPasses ?? 5); pass++) {
      const batch = await queue.listDirty(run.batchSize ?? 100);
      if (batch.length === 0) break;
      summary.passes++;

      let results: Map<string, SheetWriteResult>;
      try {
        results = await sheet.upsertLeads(batch.map((lead) => lead.row));
      } catch (error) {
        // Nothing reached the sheet. Every lead stays queued for a later run.
        summary.error = message(error);
        summary.failed += batch.length;
        for (const lead of batch) await queue.markFailed(lead, summary.error);
        break;
      }

      for (const lead of batch) {
        const result = results.get(lead.row.leadId.trim());
        await settle(queue, lead, result, summary);
      }

      // Keep the lock for the next pass; stop if someone else took it over.
      if (!(await queue.acquireLock(holder, lockSeconds))) break;
    }
  } finally {
    await queue.releaseLock(holder);
  }
  return summary;
}

async function settle(
  queue: SheetQueue,
  lead: QueuedLead,
  result: SheetWriteResult | undefined,
  summary: SheetSyncSummary,
): Promise<void> {
  switch (result?.outcome) {
    case "created":
    case "updated":
      summary.written++;
      return queue.markSynced(lead, {
        humanOwned: false,
        note: result.warnings.join("; ") || null,
      });
    case "human_owned":
      summary.humanOwned++;
      return queue.markSynced(lead, {
        // A status the bot wrote itself (Lost, for a junk lead) is not a
        // takeover by the team.
        humanOwned: fold(result.status) !== fold(lead.row.status),
        note: null,
      });
    case "duplicate":
      summary.duplicates++;
      return queue.markSynced(lead, {
        humanOwned: false,
        note: `No row: ${result.existingLeadId ?? "another row"} in the sheet already has this phone number`,
      });
    case "invalid":
      summary.failed++;
      return queue.markFailed(lead, result.problems.join("; "));
    case "conflict":
      summary.failed++;
      return queue.markFailed(lead, result.detail);
    default:
      summary.failed++;
      return queue.markFailed(lead, "The sheet pass returned no result for this lead");
  }
}
