import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseServiceAccount, parseSheetId } from "@/config/env";
import type { SheetLeadRow } from "@/ports/sheet-sync";
import type { CellValue } from "@/sheets/api";
import { GoogleSheetSync } from "@/sheets/google-sheet-sync";
import { createGoogleSheetsApi, type GoogleSheetsApi } from "@/sheets/google-sheets-api";

/**
 * The sheet rules against real Google Sheets: `npm run test:live`.
 *
 * Runs only against a COPY of the team's sheet. It needs, in .env.local:
 *   GOOGLE_SERVICE_ACCOUNT_JSON  the service account key
 *   SHEET_ID_TEST                the ID of the copy, shared with that account
 * It refuses to run if SHEET_ID_TEST is the same sheet as SHEET_ID, or if the
 * spreadsheet's name does not contain "TEST". It removes its rows at the end.
 */

const account = parseServiceAccount(process.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? "");
const testSheetId = parseSheetId(process.env.SHEET_ID_TEST ?? "");
const realSheetId = parseSheetId(process.env.SHEET_ID ?? "");
/** The team's sheet, refused as a test target even if SHEET_ID is not set.
 *  Read from the environment since the repo went public (19/12). */
const TEAM_SHEET_ID = process.env.TEAM_SHEET_ID ?? "";
// When either is missing the whole file is skipped; vitest.live.config.mts says why.
const ready = typeof account !== "string" && testSheetId !== null;

// IDs and phones unique to this run, so two runs never collide.
const stamp = Date.now().toString(36).toUpperCase();
const id = (n: number) => `SIM-T${stamp}-${n}`;
const phone = `0155${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

function lead(overrides: Partial<SheetLeadRow> = {}): SheetLeadRow {
  return {
    leadId: id(1),
    dateReceived: "2026-12-19",
    name: "=1+1", // must arrive as text, not as a formula
    phone,
    source: "Website form",
    campaign: "Live test",
    buyOrRent: "Buy",
    area: "New Cairo",
    purpose: "Live",
    unitType: "Apartment",
    sizeSqm: 150,
    budgetEgp: 6_500_000,
    paymentMethod: "Installments",
    timeline: "1-3 months",
    score: "Hot",
    status: "Assigned",
    assignedAgent: null,
    lastContact: "2026-12-19",
    nextAction: "First call",
    notes: "Live test row. Safe to delete.",
    ...overrides,
  };
}

describe.skipIf(!ready)("sheet sync against the test copy", () => {
  let api: GoogleSheetsApi;
  let sync: GoogleSheetSync;
  let demoBefore: CellValue[][];

  const rowNumberOf = async (leadId: string): Promise<number | null> => {
    const [ids] = await api.batchGet(["Leads!A1:A"]);
    const index = ids.findIndex((row) => row[0] === leadId);
    return index === -1 ? null : index + 1;
  };
  /** Columns A to U of a row, column M included, as the sheet shows them. */
  const readRow = async (rowNumber: number): Promise<CellValue[]> => {
    const [rows] = await api.batchGet([`Leads!A${rowNumber}:U${rowNumber}`]);
    return Array.from({ length: 21 }, (_, i) => rows[0]?.[i] ?? "");
  };
  const readDemoRows = async () => (await api.batchGet(["Leads!A2:U201"]))[0];

  beforeAll(async () => {
    if (typeof account === "string" || testSheetId === null) return;
    if (testSheetId === realSheetId || testSheetId === TEAM_SHEET_ID) {
      throw new Error("SHEET_ID_TEST is the team's sheet. The live tests only run against a copy.");
    }
    api = createGoogleSheetsApi(account, testSheetId);
    const title = await api.getTitle();
    if (!/test/i.test(title)) {
      throw new Error(`The spreadsheet "${title}" does not have TEST in its name. Rename the copy, or check SHEET_ID_TEST.`);
    }
    sync = new GoogleSheetSync(api);
    demoBefore = await readDemoRows();
  });

  afterAll(async () => {
    if (!api) return;
    // Remove this run's rows: blank A:L and N:U, never M.
    const [ids] = await api.batchGet(["Leads!A1:A"]);
    const blanks = ids.flatMap((row, index) =>
      String(row[0] ?? "").startsWith(`SIM-T${stamp}-`)
        ? [
            { range: `Leads!A${index + 1}:L${index + 1}`, values: [Array<CellValue>(12).fill("")] },
            { range: `Leads!N${index + 1}:U${index + 1}`, values: [Array<CellValue>(8).fill("")] },
          ]
        : [],
    );
    if (blanks.length > 0) await api.batchUpdate(blanks);
  });

  it("reads the dropdown lists from the Lists tab", async () => {
    const lists = await sync.loadLists();
    expect(lists.status).toEqual(expect.arrayContaining(["New", "Bot chatting", "Qualified", "Assigned", "Called"]));
    expect(lists.timeline).toContain("1-3 months");
    expect(lists.agent.length).toBeGreaterThan(0);
  });

  it("creates a row, with text kept as text and column M filled by the formula", async () => {
    expect(await sync.upsertLead(lead())).toEqual({ outcome: "created", warnings: [] });

    const rowNumber = await rowNumberOf(id(1));
    expect(rowNumber).not.toBeNull();
    const row = await readRow(rowNumber!);
    expect(row[1]).toBe(46375); // a real date, 2026-12-19
    expect(row[2]).toBe("=1+1"); // not 2: the name was not run as a formula
    expect(row[3]).toBe(phone); // text, leading zero intact
    expect(row[10]).toBe(150);
    expect(row[11]).toBe(6_500_000);
    expect(row[12]).toBe("6M to 10M"); // column M, never written by the bot
    expect(row[14]).toBe("1-3 months"); // not a date
    expect(row[16]).toBe("Assigned");
  });

  it("updates the same row by Lead ID, and column M follows the budget", async () => {
    const result = await sync.upsertLead(lead({ budgetEgp: 21_000_000, score: "Warm" }));
    expect(result).toEqual({ outcome: "updated", changed: true, warnings: [] });

    const [ids] = await api.batchGet(["Leads!A1:A"]);
    expect(ids.filter((row) => row[0] === id(1))).toHaveLength(1);
    const row = await readRow((await rowNumberOf(id(1)))!);
    expect(row[11]).toBe(21_000_000);
    expect(row[12]).toBe("20M+");
    expect(row[15]).toBe("Warm");
  });

  it("adds a note instead of a second row for the same phone", async () => {
    const result = await sync.upsertLead(lead({ leadId: id(2), phone: `+20${phone.slice(1)}` }));
    expect(result).toMatchObject({ outcome: "duplicate", existingLeadId: id(1), noteAdded: true });
    expect(await rowNumberOf(id(2))).toBeNull();
    const row = await readRow((await rowNumberOf(id(1)))!);
    expect(String(row[20])).toContain(`(${id(2)})`);
  });

  it("refuses a dropdown value that is not on the Lists tab", async () => {
    const result = await sync.upsertLead(lead({ leadId: id(3), phone: "01550000000", source: "Carrier pigeon" }));
    expect(result.outcome).toBe("invalid");
    expect(await rowNumberOf(id(3))).toBeNull();
  });

  it("stops changing the row once its Status is Called", async () => {
    const rowNumber = (await rowNumberOf(id(1)))!;
    // What an agent does by hand in the sheet.
    await api.batchUpdate([
      { range: `Leads!Q${rowNumber}`, values: [["Called"]] },
      { range: `Leads!U${rowNumber}`, values: [["Agent's own note"]] },
    ]);
    const theirs = await readRow(rowNumber);

    const result = await sync.upsertLead(lead({ score: "Cold", nextAction: "Nurture call", notes: "Bot note" }));

    expect(result).toEqual({ outcome: "human_owned", status: "Called" });
    expect(await readRow(rowNumber)).toEqual(theirs);
    expect((await sync.readStatuses([id(1)])).get(id(1))).toBe("Called");
  });

  it("leaves every DEMO- row exactly as it was", async () => {
    expect(await readDemoRows()).toEqual(demoBefore);
  });
});
