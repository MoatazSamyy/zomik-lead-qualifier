/**
 * Dropdown values read from the sheet's Lists tab, one array per header.
 * Nothing in the code hardcodes these lists.
 */
export interface SheetLists {
  area: string[];
  source: string[];
  buyOrRent: string[];
  purpose: string[];
  unitType: string[];
  paymentMethod: string[];
  timeline: string[];
  score: string[];
  status: string[];
  agent: string[];
}

/**
 * One row of the Leads tab: columns A:L and N:U.
 * Column M (Budget band) is an array formula in the sheet. It has no field
 * here so that nothing can ever write to it.
 */
export interface SheetLeadRow {
  leadId: string; // A
  dateReceived: string; // B, YYYY-MM-DD (Cairo date); stored as a real date
  name: string | null; // C
  phone: string; // D, written as text so the leading zero survives
  source: string; // E
  campaign: string | null; // F
  buyOrRent: string | null; // G
  area: string | null; // H
  purpose: string | null; // I
  unitType: string | null; // J
  sizeSqm: number | null; // K
  budgetEgp: number | null; // L, for Rent this is the monthly rent
  paymentMethod: string | null; // N
  timeline: string | null; // O, written as text so "1-3 months" is not read as a date
  score: string | null; // P
  status: string; // Q
  assignedAgent: string | null; // R
  lastContact: string | null; // S, YYYY-MM-DD (Cairo date); stored as a real date
  nextAction: string | null; // T
  notes: string | null; // U
}

export type SheetWriteResult =
  /** A new row was added below the last lead. */
  | { outcome: "created"; warnings: string[] }
  /**
   * The lead's row was found by Lead ID and brought up to date (A:L and N:U).
   * changed is false when the row already showed exactly this; nothing is
   * written then.
   */
  | { outcome: "updated"; changed: boolean; warnings: string[] }
  /**
   * The row shows a status the team owns (anything other than New, Bot
   * chatting, Qualified, Assigned). Nothing was written: the row is theirs.
   */
  | { outcome: "human_owned"; status: string }
  /**
   * Another row already has this phone number, so no row was created.
   * A line was added to that row's Notes unless the team owns it.
   */
  | {
      outcome: "duplicate";
      existingLeadId: string | null;
      noteAdded: boolean;
      humanOwned: boolean;
    }
  /** A required value was missing or not on the Lists tab. Nothing was written. */
  | { outcome: "invalid"; problems: string[] }
  /**
   * Someone rearranged the sheet (a sort, a new or deleted row) while the
   * write was in flight, and it landed on the wrong row. That row has been
   * put back; this lead must be synced again.
   */
  | { outcome: "conflict"; detail: string };

export interface SheetSync {
  /** The dropdown values on the Lists tab, cached for a few minutes. */
  loadLists(): Promise<SheetLists>;

  /**
   * Creates or updates one row per lead in a single pass: one read of the
   * sheet, one write. Rows are found by Lead ID, never by row number, and
   * column M is never written. Results are keyed by Lead ID.
   *
   * Throws if the sheet cannot be reached or its layout has changed; nothing
   * is lost, the caller keeps the leads queued and tries again.
   */
  upsertLeads(rows: SheetLeadRow[]): Promise<Map<string, SheetWriteResult>>;

  /** upsertLeads for one lead. */
  upsertLead(row: SheetLeadRow): Promise<SheetWriteResult>;

  /**
   * Each lead's Status cell, or null when its row is not in the sheet. The
   * engine checks this before it messages a buyer, so a row moved to Called
   * stops the bot. Answers may be a few seconds old; writes never rely on
   * them, every write re-reads the sheet first.
   */
  readStatuses(leadIds: string[]): Promise<Map<string, string | null>>;
}
