import type { SheetLists } from "@/ports/sheet-sync";

/**
 * Where things are in the team's spreadsheet. The sheet was built by hand and
 * must not be restructured, so the code adapts to it, not the other way round.
 */

export const LEADS_TAB = "Leads";
export const LISTS_TAB = "Lists";

/**
 * Row 1 of the Leads tab, columns A to U. Every pass checks these before it
 * writes, so a column someone inserted or moved stops the sync instead of
 * sending values into the wrong column.
 */
export const LEAD_HEADERS = [
  "Lead ID", // A
  "Date received", // B
  "Name", // C
  "Phone", // D
  "Source", // E
  "Campaign", // F
  "Buy / Rent", // G
  "Area", // H
  "Purpose", // I
  "Unit type", // J
  "Size (sqm)", // K
  "Budget (EGP)", // L
  "Budget band", // M: array formula in M2. Never written.
  "Payment method", // N
  "Timeline", // O
  "Score", // P
  "Status", // Q
  "Assigned agent", // R
  "Last contact", // S
  "Next action", // T
  "Notes", // U
] as const;

/** The two blocks the bot may write. Column M sits between them. */
export const LEFT = { first: "A", last: "L", width: 12 } as const;
export const RIGHT = { first: "N", last: "U", width: 8 } as const;

/** Positions inside the left block (A:L). */
export const L = {
  leadId: 0,
  dateReceived: 1,
  name: 2,
  phone: 3,
  source: 4,
  campaign: 5,
  buyOrRent: 6,
  area: 7,
  purpose: 8,
  unitType: 9,
  sizeSqm: 10,
  budgetEgp: 11,
} as const;

/** Positions inside the right block (N:U). */
export const R = {
  paymentMethod: 0,
  timeline: 1,
  score: 2,
  status: 3,
  assignedAgent: 4,
  lastContact: 5,
  nextAction: 6,
  notes: 7,
} as const;

/** Header on the Lists tab for each dropdown. Columns are found by header, not by letter. */
export const LIST_HEADERS: Record<keyof SheetLists, string> = {
  area: "Area",
  source: "Source",
  buyOrRent: "Buy / Rent",
  purpose: "Purpose",
  unitType: "Unit type",
  paymentMethod: "Payment method",
  timeline: "Timeline",
  score: "Score",
  status: "Status",
  agent: "Agent",
};

/**
 * Statuses the bot sets itself. A row showing any other status belongs to the
 * team (Called, Viewing, Deal, Lost, or one they add later) and is read-only
 * for the bot.
 */
export const BOT_OWNED_STATUSES = [
  "New",
  "Bot chatting",
  "Qualified",
  "Assigned",
] as const;

/** Rows whose Lead ID starts with one of these are never matched or written. */
export const UNTOUCHABLE_ID_PREFIXES = ["DEMO-"] as const;

/** Simulated leads. They dedupe by phone among themselves only. */
export const SIM_ID_PREFIX = "SIM-";

const fold = (text: string) => text.trim().toLowerCase();

export function isHumanOwnedStatus(status: string): boolean {
  const folded = fold(status);
  if (folded === "") return false; // a cleared cell is not a takeover
  return !BOT_OWNED_STATUSES.some((own) => fold(own) === folded);
}

export function isUntouchableId(leadId: string): boolean {
  const folded = leadId.trim().toUpperCase();
  return UNTOUCHABLE_ID_PREFIXES.some((prefix) => folded.startsWith(prefix));
}

/** A1 notation for a range on a tab; the tab name is quoted when it needs it. */
export function a1(tab: string, range: string): string {
  const name = /^[A-Za-z0-9_]+$/.test(tab)
    ? tab
    : `'${tab.replaceAll("'", "''")}'`;
  return `${name}!${range}`;
}
